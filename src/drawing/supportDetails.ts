// The support details: what the vessel stands on, one detail per support design.
//
// The general arrangement shows where a saddle, a skirt, a lug or a leg is; it is too small to show
// how each is made. Here every distinct support is cut through the plane that shows its profile, the
// faces the plane leaves are hatched, and what lies beyond is drawn by exact hidden-line removal:
//
//   - a saddle ACROSS the vessel axis, at the middle of its width, so its web, its horn angle, the
//     wear plate and the shell it carries are seen as the fabricator sets them out;
//   - a skirt, a lug or a leg THROUGH the vessel axis and the support's own centre, so its height
//     and how it meets the vessel are seen in elevation.
//
// Identical supports — the same kind, the same stated dimensions, on the same host — are one
// detail, called up "2 off": a pair of saddles is one design. Each detail carries its overall width
// and height, measured on the drawing, and the dimensions the definition states for it; nothing is
// dimensioned that the definition does not say or the section does not show.
//
// A drawing of a vessel, not general CAD (the user, 2026-12-05): regenerated whole whenever the
// definition changes.
import { solidToAssembly, type AssemblyModel, type BuiltPart } from '../assembly/buildAssembly.ts';
import { Kind, Sym, optionalDimension, type AssemblyDefinition, type ComponentDefinition } from '../definition.ts';
import type { GeometryKernel, Point2, Solid, Vec3 } from '../kernel/GeometryKernel.ts';
import {
  cross,
  dot,
  DrawingError,
  drawnParts,
  fmt,
  LEFT_MARGIN,
  MARGIN,
  notesHeight,
  Page,
  RIGHT_COLUMN,
  SCALES,
  SHEETS,
  tagOf,
  TITLE_BLOCK,
  unit,
  type DrawingOptions,
  type SheetSize,
} from './sheet.ts';

/** The kinds a vessel stands or hangs on. */
const SUPPORT_KINDS: ReadonlySet<string> = new Set([Kind.SADDLE_SUPPORT, Kind.SKIRT_SUPPORT, Kind.LUG_SUPPORT, Kind.LEG_SUPPORT]);
const PREFERRED_SCALE = 10;
const MAX_REPEATS_DRAWN = 20;
const SWEPT = new Set(['half_pipe_jacket']);
/** Paper round each detail's view: dimensions on the right and below, the stated sizes beside it, the title under it. */
const ROOM_SIDE = 62;
const ROOM_TOP = 10;
const ROOM_BOTTOM = 26;
const HATCHES = [
  { angle: 45, spacing: 0.8 },
  { angle: -45, spacing: 0.8 },
  { angle: 45, spacing: 0.5 },
  { angle: -45, spacing: 0.5 },
] as const;

type Placed = { part: BuiltPart; solid: Solid; bounds: ReturnType<GeometryKernel['bounds']> };

/** One support design, cut: in model mm on its own paper axes, u across and v up. */
interface Detail {
  readonly support: BuiltPart;
  readonly component: ComponentDefinition;
  readonly marks: readonly string[];
  readonly across: boolean;
  readonly visible: readonly (readonly Point2[])[];
  readonly hatched: readonly { readonly part: BuiltPart; readonly triangles: readonly (readonly [Point2, Point2, Point2])[] }[];
  /** The support's own extent on paper: its cut faces and what is seen of it beyond the plane. */
  readonly own: { readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number };
  readonly box: { readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number };
  /**
   * The vessel axis on paper: a point for a view across it, where a saddle's centre height is
   * measured to; u = 0 for a view through it, drawn as a chain line.
   */
  readonly axis: Point2;
  readonly notes: readonly string[];
}

/**
 * The supports a definition draws, one entry per design: the first of each group carries the
 * marks of all of them. Exported for the tests and for the parts list's QTY to agree with.
 */
export function supportGroupsOf(definition: AssemblyDefinition, model: AssemblyModel): { part: BuiltPart; component: ComponentDefinition; marks: string[] }[] {
  const byId = new Map(definition.components.map((c) => [c.id, c]));
  const groups = new Map<string, { part: BuiltPart; component: ComponentDefinition; marks: string[] }>();
  let next = 1;
  for (const part of drawnParts(model)) {
    if (!SUPPORT_KINDS.has(part.kind)) continue;
    const component = byId.get(part.componentId);
    if (!component) continue;
    const host = component.hostId ? byId.get(component.hostId) : undefined;
    const sorted = (d: Readonly<Record<string, number>> | undefined) =>
      JSON.stringify(Object.entries(d ?? {}).sort(([a], [b]) => a.localeCompare(b)));
    const key = `${part.kind}|${sorted(component.dimensions)}|${sorted(host?.dimensions)}`;
    const mark = tagOf(component.name) ?? `SP${next++}`;
    const group = groups.get(key);
    if (group) group.marks.push(mark);
    else groups.set(key, { part, component, marks: [mark] });
  }
  return [...groups.values()];
}

/**
 * The sheet of support details. Throws {@link DrawingError} where there is nothing to draw — no
 * support, or a kernel without hidden-line removal — rather than answering with an empty sheet.
 */
export function supportDetails(definition: AssemblyDefinition, model: AssemblyModel, kernel: GeometryKernel, options: DrawingOptions = {}): string {
  if (!kernel.project) throw new DrawingError('This kernel has no hidden-line removal: no view can be drawn');
  const groups = supportGroupsOf(definition, model);
  if (groups.length === 0) throw new DrawingError('The vessel has no saddle, skirt, lug or leg: no support detail to draw');

  // Every solid, once, in the assembly's frame: what the cuts are taken from.
  const solids: Placed[] = [];
  for (const part of drawnParts(model)) {
    if (SWEPT.has(part.kind)) continue;
    part.solids.forEach((solid, index) => {
      const repeats = part.copies?.[index] ?? [];
      if (repeats.length > MAX_REPEATS_DRAWN) return;
      for (const offset of [[0, 0, 0] as Vec3, ...repeats]) {
        const moved = offset.some((x) => x !== 0) ? kernel.translate(solid, offset) : solid;
        const placedSolid = solidToAssembly(kernel, moved, part.transform);
        solids.push({ part, solid: placedSolid, bounds: kernel.bounds(placedSolid) });
      }
    });
  }

  const details = groups.map((g) => sectionOf(kernel, g, solids));

  // ---------------------------------------------------------------- sheet, grid and scale
  const widest = Math.max(...details.map((d) => d.box.u1 - d.box.u0));
  const tallest = Math.max(...details.map((d) => d.box.v1 - d.box.v0));
  const layout = (sheet: SheetSize) => {
    const areaW = sheet.width - LEFT_MARGIN - MARGIN - RIGHT_COLUMN;
    const areaH = sheet.height - 2 * MARGIN;
    let best: { cols: number; scale: number; cellW: number; cellH: number; slack: number } | null = null;
    for (let cols = 1; cols <= details.length; cols++) {
      const rows = Math.ceil(details.length / cols);
      const cellW = areaW / cols;
      const cellH = areaH / rows;
      const roomW = cellW - 2 * ROOM_SIDE;
      const roomH = cellH - ROOM_TOP - ROOM_BOTTOM;
      const scale = SCALES.find((n) => widest / n <= roomW && tallest / n <= roomH);
      if (scale === undefined) continue;
      const slack = Math.min(roomW / (widest / scale), roomH / (tallest / scale));
      if (best === null || scale < best.scale || (scale === best.scale && slack > best.slack)) best = { cols, scale, cellW, cellH, slack };
    }
    return best;
  };
  let chosen: { sheet: SheetSize; cols: number; scale: number; cellW: number; cellH: number } | null = null;
  for (const sheet of SHEETS) {
    const fit = layout(sheet);
    if (fit && (fit.scale <= PREFERRED_SCALE || sheet.name === 'A0')) {
      chosen = { sheet, ...fit };
      break;
    }
  }
  if (!chosen) throw new DrawingError(`${details.length} support details of up to ${fmt(widest)} × ${fmt(tallest)} mm do not fit an A0 sheet`);
  const { sheet, cols, scale, cellW, cellH } = chosen;

  const page = new Page();
  const { out, line, text } = page;
  const frameX = LEFT_MARGIN;
  const frameY = MARGIN;
  const frameW = sheet.width - LEFT_MARGIN - MARGIN;
  const frameH = sheet.height - 2 * MARGIN;
  const columnX = frameX + frameW - RIGHT_COLUMN;
  out.push(`<rect x="${frameX}" y="${frameY}" width="${frameW}" height="${frameH}" class="frame"/>`);
  line(columnX, frameY, columnX, frameY + frameH, 'cellLine');

  const patterns: string[] = [];
  const notes: string[] = [];
  details.forEach((detail, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x0 = frameX + col * cellW;
    const y0 = frameY + row * cellH;
    if (col > 0) line(x0, y0 + 4, x0, y0 + cellH - 4, 'thin');
    if (row > 0) line(x0 + 4, y0, x0 + cellW - 4, y0, 'thin');
    const { u0, u1, v0, v1 } = detail.box;
    const cx = x0 + (cellW - ROOM_SIDE) / 2;
    const cy = y0 + ROOM_TOP + (cellH - ROOM_TOP - ROOM_BOTTOM) / 2;
    const X = (u: number) => cx + (u - (u0 + u1) / 2) / scale;
    const Y = (v: number) => cy - (v - (v0 + v1) / 2) / scale;
    const P = (q: Point2) => `${X(q[0]).toFixed(2)},${Y(q[1]).toFixed(2)}`;

    // Cut faces, hatched: one path per part, the support first.
    detail.hatched.forEach(({ triangles }, k) => {
      const hatch = HATCHES[k % HATCHES.length]!;
      const id = `s${index}-${k}`;
      patterns.push(
        `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${hatch.spacing}" height="${hatch.spacing}" patternTransform="rotate(${hatch.angle})">` +
          `<line x1="0" y1="0" x2="0" y2="${hatch.spacing}" stroke="#000" stroke-width="0.15"/></pattern>`
      );
      const d = triangles
        .map((t) => {
          const [a, b, c] = t.map((q) => [X(q[0]), Y(q[1])] as const);
          const wound = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0 ? [a, c, b] : [a, b, c];
          return 'M' + wound.map((q) => `${q[0].toFixed(2)},${q[1].toFixed(2)}`).join('L') + 'Z';
        })
        .join('');
      out.push(`<path d="${d}" fill="url(#${id})" stroke="none"/>`);
    });
    out.push(`<path d="${detail.visible.map((l) => 'M' + l.map(P).join('L')).join('')}" class="visible"/>`);

    // The vessel axis: a centre mark and the height to it from the base, or a chain line through the view.
    const [au, av] = detail.axis;
    if (detail.across) {
      line(X(au) - 6, Y(av), X(au) + 6, Y(av), 'centre');
      line(X(au), Y(av) - 6, X(au), Y(av) + 6, 'centre');
      const left = X(Math.min(detail.own.u0, u0)) - 7;
      line(X(detail.own.u0) - 1, Y(detail.own.v0), left - 1, Y(detail.own.v0), 'thin');
      line(X(au) - 7, Y(av), left - 1, Y(av), 'thin');
      out.push(`<line x1="${left.toFixed(2)}" y1="${Y(detail.own.v0).toFixed(2)}" x2="${left.toFixed(2)}" y2="${Y(av).toFixed(2)}" class="dim both"/>`);
      text(left - 1.2, (Y(detail.own.v0) + Y(av)) / 2, `${fmt(av - detail.own.v0)} to axis`, { anchor: 'middle', rotate: true, size: 2.8 });
    } else if (au >= u0 && au <= u1) {
      // Only where the view reaches it: a leg or a lug stands off at the shell, far from the axis.
      line(X(au), Y(v0) + 3, X(au), Y(v1) - 3, 'centre');
    }

    // Overall width below the support, overall height on its right: both measured on the drawing.
    const own = detail.own;
    const below = Y(own.v0) + 7;
    line(X(own.u0), Y(own.v0) + 1, X(own.u0), below + 1, 'thin');
    line(X(own.u1), Y(own.v0) + 1, X(own.u1), below + 1, 'thin');
    out.push(`<line x1="${X(own.u0).toFixed(2)}" y1="${below.toFixed(2)}" x2="${X(own.u1).toFixed(2)}" y2="${below.toFixed(2)}" class="dim both"/>`);
    text((X(own.u0) + X(own.u1)) / 2, below - 1.2, fmt(own.u1 - own.u0), { anchor: 'middle', size: 2.8 });
    const right = X(Math.max(own.u1, u1)) + 7;
    line(X(own.u1) + 1, Y(own.v0), right + 1, Y(own.v0), 'thin');
    line(X(own.u1) + 1, Y(own.v1), right + 1, Y(own.v1), 'thin');
    out.push(`<line x1="${right.toFixed(2)}" y1="${Y(own.v0).toFixed(2)}" x2="${right.toFixed(2)}" y2="${Y(own.v1).toFixed(2)}" class="dim both"/>`);
    text(right - 1.2, (Y(own.v0) + Y(own.v1)) / 2, fmt(own.v1 - own.v0), { anchor: 'middle', rotate: true, size: 2.8 });

    // What the definition states for it, beside the view: its own words, every one.
    const stated = Object.entries(detail.component.dimensions).map(([symbol, value]) => statedLine(symbol, value));
    const listX = Math.min(right + 6, x0 + cellW - ROOM_SIDE + 4);
    text(listX, Y(v1) + 2, 'STATED', { size: 2.6, bold: true });
    stated.forEach((l, i) => text(listX, Y(v1) + 6 + i * 3.6, l, { size: 2.3 }));
    if (stated.length === 0) text(listX, Y(v1) + 6, 'nothing: drawn to its host', { size: 2.3 });

    const count = detail.marks.length;
    // A leg_support is a whole set in one part: its legs are counted in the title, not as parts.
    const legs = detail.support.kind === Kind.LEG_SUPPORT ? (optionalDimension(detail.component, Sym.LEG_COUNT) ?? 1) : 1;
    const name = legs > 1 ? `${legs} LEGS` : kindName(detail.support.kind);
    const title = `DETAIL ${detail.marks.join(', ')} — ${name}${count > 1 ? `, ${count} off` : ''}`;
    text(cx, y0 + cellH - ROOM_BOTTOM + 13, title, { anchor: 'middle', size: 3.4, bold: true });
    text(cx, y0 + cellH - ROOM_BOTTOM + 17.5, `${detail.across ? 'SECTION ACROSS THE VESSEL AXIS' : 'SECTION THROUGH THE VESSEL AXIS'}  1:${scale}`, { anchor: 'middle', size: 2.6 });
    notes.push(...detail.notes);
  });

  // ---------------------------------------------------------------- notes and title block
  const titleY = frameY + frameH - TITLE_BLOCK;
  const generated = [
    'Dimensions in mm. A saddle is cut across the vessel axis at the middle of its width; a skirt, lug or leg through the vessel axis and its own centre. The near half is removed.',
    'Identical supports, the same kind and stated sizes on the same host, are one detail. Overall sizes are measured on the section; STATED lists what the definition says.',
    'Generated from the vessel definition: not for construction until checked and approved.',
    ...notes,
  ];
  page.notes(columnX + 5, titleY - notesHeight(generated), generated);
  page.titleBlock(columnX, titleY, 'SUPPORT DETAILS', `1:${scale}`, sheet, options);
  return page.document(sheet, `${options.title ?? 'Vessel'} — support details`, '', patterns.join(''));
}

/** A stated dimension as the list prints it: its symbol in words, its value, a degree sign on an angle. */
function statedLine(symbol: string, value: number): string {
  const words = symbol.replace(/_/g, ' ');
  const shown = String(+value.toFixed(2));
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} ${shown}${symbol.endsWith('_angle') ? '°' : ''}`;
}

function kindName(kind: string): string {
  return kind.replace(/_support$/, '').replace(/_/g, ' ').toUpperCase();
}

/**
 * One support cut: the solids within reach of it, clipped to a disc across the plane, their near
 * halves taken away, the support's far half projected; and every face on the plane, triangulated.
 */
function sectionOf(kernel: GeometryKernel, group: { part: BuiltPart; component: ComponentDefinition; marks: string[] }, solids: readonly Placed[]): Detail {
  const support = group.part;
  const own = solids.filter((s) => s.part === support);
  const corner = (pick: (s: Placed, i: number) => number, f: (...v: number[]) => number): Vec3 => [
    f(...own.map((s) => pick(s, 0))),
    f(...own.map((s) => pick(s, 1))),
    f(...own.map((s) => pick(s, 2))),
  ];
  const min = corner((s, i) => s.bounds.min[i]!, Math.min);
  const max = corner((s, i) => s.bounds.max[i]!, Math.max);
  const o: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const z: Vec3 = [0, 0, 1];
  const radialOf = (q: Vec3): Vec3 => (Math.hypot(q[0], q[1]) > 1 ? unit([q[0], q[1], 0]) : [1, 0, 0]);

  // A saddle is seen across the axis, the vessel above it; anything else through the axis, upright.
  // A set of legs centres on the axis, which names no direction: the plane then goes through the
  // first of them, the one at the placement's azimuth.
  const across = support.kind === Kind.SADDLE_SUPPORT;
  const first = own[0]!.bounds;
  const firstCentre: Vec3 = [(first.min[0] + first.max[0]) / 2, (first.min[1] + first.max[1]) / 2, 0];
  const radial = radialOf(Math.hypot(o[0], o[1]) > 1 ? o : firstCentre);
  const n: Vec3 = across ? z : unit(cross(z, radial));
  const up: Vec3 = across ? ([-radial[0], -radial[1], 0] as Vec3) : z;
  const right = unit(cross(n, up));
  const towards = cross(right, up);
  const paper = (q: Vec3): Point2 => [dot(q, right), dot(q, up)];

  const half = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2;
  const radius = half + Math.max(0.15 * half, 60);
  const region = kernel.tube({ origin: o, axis: n }, 0, radius, -radius, radius);
  const reach = 4 * radius;
  const near = kernel.tube({ origin: o, axis: towards }, 0, reach, 0, reach);
  const rb = kernel.bounds(region);
  const overlaps = (b: Placed['bounds']) => [0, 1, 2].every((i) => b.min[i]! <= rb.max[i]! && b.max[i]! >= rb.min[i]!);

  const far: Solid[] = [];
  const cut = new Map<BuiltPart, (readonly [Point2, Point2, Point2])[]>();
  const notes: string[] = [];
  const outline: Point2[][] = [];
  const tolerance = Math.max(radius * 2e-3, 0.05);
  for (const { part, solid, bounds } of solids) {
    if (!overlaps(bounds)) continue;
    let piece: Solid;
    try {
      piece = kernel.intersect(solid, region);
      if (kernel.volume(piece) < 1e-3) continue;
    } catch {
      continue;
    }
    // A piece wholly to one side of the plane — another leg of a set — has no cut face to hatch.
    const pb = kernel.bounds(piece);
    const sides = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => {
      const q: Vec3 = [(k & 1 ? pb.max : pb.min)[0]!, (k & 2 ? pb.max : pb.min)[1]!, (k & 4 ? pb.max : pb.min)[2]!];
      return dot([q[0] - o[0], q[1] - o[1], q[2] - o[2]], n);
    });
    const straddles = Math.min(...sides) < 0 && Math.max(...sides) > 0;
    if (straddles) {
      try {
        const sheet = kernel.section(piece, o, n);
        const mesh = kernel.tessellate(sheet, tolerance);
        const at = (i: number): Point2 => paper([mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!]);
        const triangles = cut.get(part) ?? [];
        for (let t = 0; t < mesh.indices.length; t += 3) triangles.push([at(mesh.indices[t]!), at(mesh.indices[t + 1]!), at(mesh.indices[t + 2]!)]);
        if (triangles.length > 0) cut.set(part, triangles);
        const l = mesh.lines;
        for (let i = 0; i + 5 < l.length; i += 6) outline.push([paper([l[i]!, l[i + 1]!, l[i + 2]!]), paper([l[i + 3]!, l[i + 4]!, l[i + 5]!])]);
      } catch {
        notes.push(`${part.name}: its cut faces could not be found, so they are not hatched.`);
      }
    }
    // Only the support is drawn beyond the plane: the vessel is shown by its cut alone.
    if (part !== support) continue;
    try {
      const halfSolid = kernel.cut(piece, [near]);
      if (kernel.volume(halfSolid) > 1e-3) far.push(halfSolid);
    } catch {
      notes.push(`${part.name}: could not be halved, so what lies beyond the plane is not drawn.`);
    }
  }
  const projected = far.length > 0 ? kernel.project!(far, towards, right, tolerance) : { visible: [], hidden: [] };
  const visible = [...projected.visible, ...outline];

  const order = (part: BuiltPart) => (part === support ? 0 : 1);
  const hatched = [...cut.entries()].sort((x, y) => order(x[0]) - order(y[0])).map(([part, triangles]) => ({ part, triangles }));
  const ownPoints = [...(cut.get(support) ?? []).flat(), ...projected.visible.flat()];
  const ownBox = extent(ownPoints) ?? extent([paper(min), paper(max)])!;
  // Across the axis the axis is a point, and the view reaches up to it: the saddle's centre height
  // is the first thing set out. Through the axis it is the line u = 0.
  const axis = paper([0, 0, o[2]]);
  const drawn = [...visible.flat(), ...hatched.flatMap((h) => h.triangles.flat())];
  const box = extent(across ? [...drawn, axis] : drawn) ?? ownBox;
  return { support, component: group.component, marks: group.marks, across, visible, hatched, own: ownBox, box, axis, notes };
}

/** The box round some points on paper; null for none. A loop, not a spread: a section has many. */
function extent(points: readonly Point2[]): { u0: number; u1: number; v0: number; v1: number } | null {
  if (points.length === 0) return null;
  let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [u, v] of points) {
    if (u < u0) u0 = u;
    if (u > u1) u1 = u;
    if (v < v0) v0 = v;
    if (v > v1) v1 = v;
  }
  return { u0, u1, v0, v1 };
}
