// The vessel's weld map: every welded joint numbered on a section through the vessel's axis, with
// a schedule saying what each joint is, which ASME VIII-2 §4.2.2 category places it, where it is
// and what weld the definition states for it.
//
// The joints are the ones `derivePorts` finds — two parts of the run end to end, a neck through
// its host, a part welded to a wall, a bundle's tube ends — plus one longitudinal seam per rolled
// course, at the azimuth the shell development puts it. A category PLACES a joint and nothing more:
// which weld types it may take is §4.2's business and how it is examined Part 7's, and neither
// reads the drawing alone. A bolted or clamped joint is not a weld and is counted, not listed.

import { solidToAssembly, type AssemblyModel, type BuiltPart } from '../assembly/buildAssembly.ts';
import { Kind, type AssemblyDefinition } from '../definition.ts';
import type { GeometryKernel, Solid, Vec3 } from '../kernel/GeometryKernel.ts';
import { derivePorts, type Joint, type Port } from '../ports/ports.ts';
import {
  DrawingError,
  LEFT_MARGIN,
  MARGIN,
  Page,
  RIGHT_COLUMN,
  ROW,
  SCALES,
  SHEETS,
  TITLE_BLOCK,
  drawnParts,
  fmt,
  notesHeight,
  tagOf,
  type DrawingOptions,
  type SheetSize,
} from './sheet.ts';
import { coursesOf } from './shellDevelopment.ts';

export type WeldCategory = 'A' | 'B' | 'C' | 'D' | null;

/** One welded joint. */
export interface WeldRow {
  readonly mark: string;
  /** The two parts, as their marks. */
  readonly between: readonly [string, string];
  readonly type: string;
  /** §4.2.2's category, null for a joint it does not place: an attachment, a jacket, a tube end. */
  readonly category: WeldCategory;
  /** What the category or its absence rests on. */
  readonly basis: string;
  /** Where the joint is, in the assembly's frame: a point for a balloon, and a line for a seam. */
  readonly at: readonly [number, number, number];
  readonly seam?: { readonly z0: number; readonly z1: number };
  readonly location: string;
  /** The weld as stated on the joint, `symbol value` pairs; empty when nothing is stated. */
  readonly weld: string;
  readonly multiplicity: number;
}

export interface WeldMap {
  readonly rows: readonly WeldRow[];
  /** Joints of the run that are bolted or clamped, not welded. */
  readonly unwelded: number;
}

/** Parts whose joint to the run §4.2.2.c puts in Category C. */
const CATEGORY_C = new Set<string>([
  Kind.FLAT_HEAD,
  Kind.INTEGRAL_FLANGE,
  Kind.LOOSE_FLANGE,
  Kind.SPHERICALLY_DISHED_COVER,
  Kind.DISHED_COVER_TYPE_B,
  Kind.DISHED_COVER_TYPE_C,
  Kind.DISHED_COVER_TYPE_D,
  Kind.QUICK_ACTUATING_CLOSURE,
  Kind.U_TUBE_TUBESHEET,
  Kind.FIXED_TUBESHEET,
  Kind.FLOATING_TUBESHEET_IMMERSED,
  Kind.FLOATING_TUBESHEET_EXTERNALLY_SEALED,
  Kind.FLOATING_TUBESHEET_INTERNALLY_SEALED,
]);
/** Parts whose circumferential joint to the run §4.2.2.a puts in Category A. */
const CATEGORY_A_CIRCUMFERENTIAL = new Set<string>([Kind.HEMISPHERICAL_HEAD, Kind.SPHERICAL_SHELL]);
/** Mounted parts that carry pressure through their host's wall: §4.2.2.d's nozzles. */
const NOZZLES = new Set<string>([
  Kind.RADIAL_NOZZLE,
  Kind.HILLSIDE_NOZZLE,
  Kind.ANGLED_NOZZLE,
  Kind.PERPENDICULAR_NOZZLE,
  Kind.AXIAL_NOZZLE,
  Kind.SHELL_BOSS,
  Kind.HEAD_POLE_BOSS,
]);
const JACKETS = new Set<string>([Kind.HALF_PIPE_JACKET, Kind.JACKET_CLOSURE]);
/** Courses rolled from plate, each with one longitudinal seam. */
const ROLLED = new Set<string>([Kind.CYLINDRICAL_SHELL, Kind.CONICAL_SHELL]);

const componentOf = (portId: string) => portId.slice(portId.indexOf('@') + 1);

/** The schedule itself, without the sheet: the run's joints up the axis, then the seams, then what is mounted. */
export function weldMapOf(definition: AssemblyDefinition, model: AssemblyModel): WeldMap {
  const parts = new Map(drawnParts(model).map((p) => [p.componentId, p]));
  if (parts.size === 0) throw new DrawingError('No part of the vessel is built: no joint to map');
  const { ports, joints } = derivePorts(definition, model);
  const portById = new Map(ports.map((p) => [p.id, p]));
  const label = (id: string) => {
    const part = parts.get(id);
    return part ? (tagOf(part.name) ?? part.name) : id;
  };

  const run: Omit<WeldRow, 'mark'>[] = [];
  const mounted: Omit<WeldRow, 'mark'>[] = [];
  let unwelded = 0;
  for (const joint of joints) {
    if (joint.kind === 'bolted' || joint.kind === 'clamped') {
      unwelded++;
      continue;
    }
    const [a, b] = joint.ports.map((id) => portById.get(id)) as [Port | undefined, Port | undefined];
    if (!a || !b) continue;
    const [pa, pb] = [parts.get(componentOf(a.id)), parts.get(componentOf(b.id))];
    if (!pa || !pb) continue;
    const row = { between: [label(pa.componentId), label(pb.componentId)] as const, weld: weldOf(joint), multiplicity: joint.multiplicity ?? 1 };
    if (joint.sourceRule === 'run adjacency') {
      const radius = a.meanRadius ?? b.meanRadius ?? 0;
      const { category, basis } = runCategory(pa, pb);
      run.push({
        ...row,
        type: 'Butt, circumferential',
        category,
        basis,
        at: [a.location[0] + radius, a.location[1], a.location[2]],
        location: `z ${fmt(a.location[2])}`,
      });
    } else {
      // The host is first in a mounted joint's id; the other port is the part mounted on it.
      const part = pa.hostId === null || pa.componentId === pb.hostId ? pb : pa;
      const { type, category, basis } = mountedCategory(part, joint);
      const at = (part === pb ? b : a).location;
      mounted.push({ ...row, type, category, basis, at, location: `z ${fmt(at[2])}, ${fmt(azimuthOf(at))}°` });
    }
  }

  const seams: Omit<WeldRow, 'mark'>[] = [];
  let courses: ReturnType<typeof coursesOf>['courses'] = [];
  try {
    courses = coursesOf(definition, model).courses;
  } catch {
    courses = [];
  }
  for (const course of courses) {
    if (!ROLLED.has(course.part.kind)) continue;
    const phi = (course.seam * Math.PI) / 180;
    const [r, z] = [(course.lower[0] + course.upper[0]) / 2, (course.lower[1] + course.upper[1]) / 2];
    const mark = label(course.part.componentId);
    seams.push({
      between: [mark, mark],
      type: 'Butt, longitudinal',
      category: 'A',
      basis: '§4.2.2.a: a longitudinal joint within the shell',
      at: [r * Math.cos(phi), r * Math.sin(phi), z],
      seam: { z0: course.lower[1], z1: course.upper[1] },
      location: `seam at ${fmt(course.seam)}°`,
      weld: '',
      multiplicity: 1,
    });
  }

  run.sort((x, y) => x.at[2] - y.at[2]);
  seams.sort((x, y) => x.at[2] - y.at[2]);
  mounted.sort((x, y) => x.at[2] - y.at[2] || azimuthOf(x.at) - azimuthOf(y.at));
  const rows = [...run, ...seams, ...mounted].map((r, i): WeldRow => ({ ...r, mark: `W${i + 1}` }));
  return { rows, unwelded };
}

function runCategory(a: BuiltPart, b: BuiltPart): { category: WeldCategory; basis: string } {
  if (CATEGORY_C.has(a.kind) || CATEGORY_C.has(b.kind)) {
    return { category: 'C', basis: '§4.2.2.c: a flange, cover, tubesheet or flat head to the run' };
  }
  if (CATEGORY_A_CIRCUMFERENTIAL.has(a.kind) || CATEGORY_A_CIRCUMFERENTIAL.has(b.kind)) {
    return { category: 'A', basis: '§4.2.2.a: a hemispherical head or a sphere, circumferentially' };
  }
  return { category: 'B', basis: '§4.2.2.b: circumferential, within the shell or to a formed head' };
}

function mountedCategory(part: BuiltPart, joint: Joint): { type: string; category: WeldCategory; basis: string } {
  if (joint.kind === 'tube_to_tubesheet') {
    return { type: `Tube to tubesheet ×${joint.multiplicity ?? 1}`, category: null, basis: 'sized by §4.18.10, not placed by §4.2.2' };
  }
  if (NOZZLES.has(part.kind) || joint.kind === 'set_in_nozzle') {
    return { type: joint.kind === 'set_in_nozzle' ? 'Nozzle, set in' : 'Nozzle, set on', category: 'D', basis: '§4.2.2.d: a nozzle to its host' };
  }
  if (JACKETS.has(part.kind)) {
    return { type: 'Jacket to vessel', category: null, basis: 'a jacket closure, §4.11' };
  }
  return { type: 'Attachment, fillet', category: null, basis: 'a non-pressure attachment' };
}

const azimuthOf = (p: readonly [number, number, number] | readonly number[]) => {
  if (Math.hypot(p[0]!, p[1]!) < 1e-6) return 0;
  return ((Math.atan2(p[1]!, p[0]!) * 180) / Math.PI + 360) % 360;
};

function weldOf(joint: Joint): string {
  if (!joint.weld) return '';
  return Object.entries(joint.weld)
    .map(([symbol, value]) => `${symbol.replace(/_/g, ' ')} ${Number(value.toPrecision(4))}`)
    .join(', ');
}

const COLUMNS = [
  { title: 'MARK', width: 13 },
  { title: 'JOINT', width: 34 },
  { title: 'TYPE', width: 50 },
  { title: 'CAT.', width: 11 },
  { title: 'LOCATION', width: 34 },
  { title: 'WELD STATED', width: 38 },
] as const;
const TABLE_WIDTH = COLUMNS.reduce((s, c) => s + c.width, 0);

/** The weld map on an ISO A sheet: a section through the axis with every joint ballooned, and its schedule. */
export function weldMap(definition: AssemblyDefinition, model: AssemblyModel, kernel: GeometryKernel, options: DrawingOptions = {}): string {
  const map = weldMapOf(definition, model);
  if (map.rows.length === 0) throw new DrawingError('The vessel has no welded joint to map');
  const counts = (['A', 'B', 'C', 'D'] as const).map((c) => [c, map.rows.filter((r) => r.category === c).length] as const).filter(([, n]) => n > 0);
  const notes = [
    'Categories per ASME VIII-2 §4.2.2: A longitudinal joints, and hemispherical heads and spheres circumferentially; B other circumferential joints; C flanges, covers, tubesheets and flat heads; D nozzles. A category places a joint: the weld types it may take are §4.2\'s, and its examination Part 7\'s.',
    `${counts.map(([c, n]) => `${n} in Category ${c}`).join(', ')}${map.rows.some((r) => r.category === null) ? `; ${map.rows.filter((r) => r.category === null).length} not placed by §4.2.2 (attachments, jackets, tube ends)` : ''}.`,
    'Each rolled course has one longitudinal seam, at the azimuth the shell development gives it: shown as a centre line on the section, seen through the wall.',
    ...(map.unwelded > 0 ? [`${map.unwelded} bolted or clamped joint${map.unwelded === 1 ? ' is' : 's are'} not welds and ${map.unwelded === 1 ? 'is' : 'are'} not listed.`] : []),
    'WELD STATED is what the definition states on the joint; a blank says nothing is stated, not that no weld is needed.',
    'Generated from the vessel definition: not for construction until checked and approved.',
  ];
  const notesH = notesHeight(notes);
  const frame = (sheet: SheetSize) => ({ x: LEFT_MARGIN, y: MARGIN, w: sheet.width - LEFT_MARGIN - MARGIN, h: sheet.height - 2 * MARGIN });
  const capacity = (sheet: SheetSize) => Math.floor((frame(sheet).h - TITLE_BLOCK - notesH - 20) / ROW) - 1;

  // ---------------------------------------------------------------- the section, every part cut through the axis
  // Each solid in the assembly's frame, its copies with it; a bundle's tubes and a swept jacket are
  // left out, being hundreds of solids or one slow one, and their joints are ballooned all the same.
  const solids: Solid[] = [];
  // A saddle declares the vessel horizontal, and which side of the axis it stands on is down.
  let saddleSide = 0;
  for (const part of drawnParts(model)) {
    if (part.kind === Kind.TUBE_BUNDLE || part.kind === Kind.HALF_PIPE_JACKET) continue;
    part.solids.forEach((solid, index) => {
      const repeats = part.copies?.[index] ?? [];
      if (repeats.length > 24) return;
      for (const offset of [[0, 0, 0] as Vec3, ...repeats]) {
        const moved = offset.some((x) => x !== 0) ? kernel.translate(solid, offset) : solid;
        const placedSolid = solidToAssembly(kernel, moved, part.transform);
        solids.push(placedSolid);
        if (part.kind === Kind.SADDLE_SUPPORT) {
          const b = kernel.bounds(placedSolid);
          saddleSide += b.min[0]! + b.max[0]!;
        }
      }
    });
  }
  const horizontal = saddleSide !== 0;
  // Into the view's own (right, up): upright, x right and z up; lying down, z right and the side
  // away from the saddles up.
  const up = saddleSide > 0 ? -1 : 1;
  const view = (x: number, z: number): [number, number] => (horizontal ? [z, up * x] : [x, z]);
  const outline: [number, number, number, number][] = [];
  const all = solids.map((s) => kernel.bounds(s));
  const span = {
    x0: Math.min(...all.map((b) => b.min[0]!)),
    x1: Math.max(...all.map((b) => b.max[0]!)),
    z0: Math.min(...all.map((b) => b.min[2]!)),
    z1: Math.max(...all.map((b) => b.max[2]!)),
  };
  const tolerance = Math.max((span.z1 - span.z0) * 1e-3, 0.1);
  for (const solid of solids) {
    try {
      const mesh = kernel.tessellate(kernel.section(solid, [0, 0, 0], [0, 1, 0]), tolerance);
      const l = mesh.lines;
      for (let i = 0; i + 5 < l.length; i += 6) outline.push([l[i]!, l[i + 2]!, l[i + 3]!, l[i + 5]!]);
    } catch {
      // A part the plane does not reach has nothing to cut.
    }
  }

  const corners = [view(span.x0, span.z0), view(span.x1, span.z1)];
  const box = {
    u0: Math.min(corners[0]![0], corners[1]![0]),
    u1: Math.max(corners[0]![0], corners[1]![0]),
    v0: Math.min(corners[0]![1], corners[1]![1]),
    v1: Math.max(corners[0]![1], corners[1]![1]),
  };

  // The smallest sheet that takes the schedule and the view at an ISO scale, with room for a row
  // or a column of balloons each side.
  const BALLOONS = 40;
  const fitOf = (sheet: SheetSize) => {
    const f = frame(sheet);
    const roomW = f.w - RIGHT_COLUMN - (horizontal ? 10 : 2 * BALLOONS + 10);
    const roomH = f.h - 30 - (horizontal ? 2 * BALLOONS : 0);
    const scale = SCALES.find((n) => (box.u1 - box.u0) / n <= roomW && (box.v1 - box.v0) / n <= roomH);
    return { scale, fits: scale !== undefined && capacity(sheet) >= map.rows.length };
  };
  const sheet = SHEETS.find((s) => fitOf(s).fits) ?? SHEETS.find((s) => fitOf(s).scale !== undefined) ?? SHEETS[SHEETS.length - 1]!;
  const scale = fitOf(sheet).scale ?? SCALES[SCALES.length - 1]!;
  const fit = Math.min(map.rows.length, capacity(sheet));

  const page = new Page();
  const { out, line, text } = page;
  const f = frame(sheet);
  out.push(`<rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" class="frame"/>`);
  const viewW = f.w - RIGHT_COLUMN;
  const cx = f.x + viewW / 2 - (box.u0 + box.u1) / 2 / scale;
  const cy = f.y + 12 + (f.h - 30) / 2 + (box.v0 + box.v1) / 2 / scale;
  const paper = (x: number, z: number): [number, number] => {
    const [u, v] = view(x, z);
    return [cx + u / scale, cy - v / scale];
  };
  for (const [x1, z1, x2, z2] of outline) line(...paper(x1, z1), ...paper(x2, z2), 'visible');
  // The axis, carried 6 mm past the vessel at each end.
  const [a0, a1] = [paper(0, span.z0), paper(0, span.z1)];
  const length = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) || 1;
  const [dx, dy] = [((a1[0] - a0[0]) / length) * 6, ((a1[1] - a0[1]) / length) * 6];
  line(a0[0] - dx, a0[1] - dy, a1[0] + dx, a1[1] + dy, 'centre');

  // Balloons in a line each side of the view — columns left and right of an upright vessel, rows
  // above and below one lying down — on the side the joint lies. Each line is stacked in the order
  // of the points it serves, so no two leaders cross: pushed along to clear the one before, then
  // pulled back if it ran off the view.
  const GAP = 7;
  const [pu0, pv0] = [cx + box.u0 / scale, cy - box.v1 / scale];
  const [pu1, pv1] = [cx + box.u1 / scale, cy - box.v0 / scale];
  const rows = map.rows.slice(0, fit).map((row) => {
    const [px, py] = paper(row.at[0], row.at[2]);
    const side = (horizontal ? view(row.at[0], row.at[2])[1] : row.at[0]) >= 0 ? 1 : -1;
    return { row, px, py, side, at: horizontal ? px : py, b: 0 };
  });
  const end = horizontal ? f.x + viewW - 8 : f.y + f.h - 16;
  for (const side of [1, -1]) {
    const run = rows.filter((r) => r.side === side).sort((a, b) => a.at - b.at || (horizontal ? a.py - b.py : a.px - b.px));
    run.forEach((r, i) => (r.b = i === 0 ? r.at : Math.max(r.at, run[i - 1]!.b + GAP)));
    if (run.length > 0 && run[run.length - 1]!.b > end) {
      for (let i = run.length - 1; i >= 0; i--) run[i]!.b = Math.min(run[i]!.b, i === run.length - 1 ? end : run[i + 1]!.b - GAP);
    }
  }
  for (const { row, px, py, side, b } of rows) {
    if (row.seam) line(...paper(row.at[0], row.seam.z0), ...paper(row.at[0], row.seam.z1), 'centre');
    const [bx, by] = horizontal ? [b, side > 0 ? pv0 - 12 : pv1 + 12] : [side > 0 ? pu1 + 12 : pu0 - 12, b];
    const [lx, ly] = horizontal ? [bx, by + side * 3.2] : [bx - side * 3.2, by];
    line(px, py, lx, ly, 'thin');
    out.push(`<circle cx="${bx.toFixed(2)}" cy="${by.toFixed(2)}" r="3.2" class="thin"/>`);
    text(bx, by + 1, row.mark, { size: 2.4, anchor: 'middle', bold: true });
  }
  text(f.x + viewW / 2, f.y + f.h - 8, `SECTION THROUGH THE VESSEL AXIS 1:${scale}`, { size: 3, anchor: 'middle', bold: true });

  // ---------------------------------------------------------------- the schedule, in the right column
  const columnX = f.x + f.w - RIGHT_COLUMN;
  const tableY = f.y + 12;
  const tw = RIGHT_COLUMN;
  const stretch = tw / TABLE_WIDTH;
  const xs = COLUMNS.reduce<number[]>((acc, c, i) => [...acc, (acc[i] ?? 0) + c.width * stretch], [0]);
  line(columnX, f.y, columnX, f.y + f.h, 'cellLine');
  text(columnX + 2, tableY - 3, 'WELD SCHEDULE', { size: 3.6, bold: true });
  const bodyRows = fit + 1;
  out.push(`<rect x="${columnX}" y="${tableY}" width="${tw}" height="${bodyRows * ROW}" class="cell"/>`);
  COLUMNS.forEach((c, i) => {
    if (i > 0) line(columnX + xs[i]!, tableY, columnX + xs[i]!, tableY + bodyRows * ROW, 'cellLine');
    text(columnX + xs[i]! + 1.2, tableY + 4.8, c.title, { size: 2.4, bold: true });
  });
  const clip = (value: string, width: number) => (value.length * 1.35 > width - 2 ? `${value.slice(0, Math.max(1, Math.floor((width - 2) / 1.35) - 1))}…` : value);
  map.rows.slice(0, fit).forEach((r, k) => {
    const y = tableY + (k + 1) * ROW;
    line(columnX, y, columnX + tw, y, 'cellLine');
    const joint = r.between[0] === r.between[1] ? r.between[0] : `${r.between[0]} – ${r.between[1]}`;
    [r.mark, joint, r.type, r.category ?? '—', r.location, r.weld || ''].forEach((value, i) =>
      text(columnX + xs[i]! + 1.2, y + 4.8, clip(value, xs[i + 1]! - xs[i]!), { size: 2.4, bold: i === 0 })
    );
  });
  if (map.rows.length > fit) text(columnX + 2, tableY + bodyRows * ROW + 4, `… and ${map.rows.length - fit} more joints`, { size: 2.4 });

  // ---------------------------------------------------------------- notes and title block
  const titleY = f.y + f.h - TITLE_BLOCK;
  const notesY = titleY - notesH;
  line(columnX, notesY, f.x + f.w, notesY, 'cellLine');
  page.notes(columnX + 5, notesY, notes);
  page.titleBlock(columnX, titleY, 'WELD MAP', `1:${scale}`, sheet, options);
  return page.document(sheet, `${options.title ?? 'Vessel'} — weld map`);
}
