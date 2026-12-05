// The shell development: the third sheet of a vessel's drawing set, after the general arrangement
// and the nozzle details. It shows each rolled course flat, as it is cut from plate before it is
// rolled.
//
// Formed heads are bought already formed and are not developed. Every cylindrical or conical course
// is unrolled on its mean diameter, which is the surface whose length does not change in rolling:
// a cylinder becomes a rectangle πDm long, and a cone becomes an annular sector. Every opening cut in
// the course is unrolled with it, to its TRUE SHAPE: the line where the hole meets the mid-surface.
// That outline is what a fabricator marks out on the flat plate, and on a cylinder it is not a
// circle. A radial hole unrolls wider round the shell than it is tall. A hillside hole unrolls
// lopsided. A hole in a cone also turns with the cone's slope.
//
// Each course's longitudinal seam is placed by the same rule the model uses when it turns a wall
// clear of its openings. The seam stays at 0° unless an opening comes near it; otherwise it goes
// mid-way across the widest gap. One thing is added to that rule: the seams of two courses welded
// to each other are kept apart. The seam a course was given becomes an obstacle for the next course,
// so no two longitudinal seams meet at one circumferential joint.
//
// This is a drawing of a vessel, not general CAD (the user's ruling, 2026-12-05). It has no editable
// views; it is regenerated whole whenever the definition changes.
import type { AssemblyModel, BuiltPart } from '../assembly/buildAssembly.ts';
import { toAssembly } from '../assembly/buildAssembly.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../definition.ts';
import type { GeometryKernel, Point2, Vec3 } from '../kernel/GeometryKernel.ts';
import {
  cross,
  DrawingError,
  drawnParts,
  fmt,
  LEFT_MARGIN,
  MARGIN,
  NOTES,
  openingsOf,
  Page,
  RIGHT_COLUMN,
  ROW,
  SCALES,
  SHEETS,
  TITLE_BLOCK,
  unit,
  type DrawingOptions,
  type Placed,
  type SheetSize,
} from './sheet.ts';

/** The kinds that are rolled from plate and can be developed flat. */
const DEVELOPED = new Set(['cylindrical_shell', 'conical_shell']);
/** Developed no coarser than this where any sheet allows it; a coarser scale belongs on a larger sheet. */
const PREFERRED_SCALE = 25;
/** Room round each development on paper: azimuth marks above; the length and caption below; the height on the left. */
const ROOM_TOP = 12;
const ROOM_BOTTOM = 20;
const ROOM_LEFT = 16;
const ROOM_RIGHT = 8;
/** Points round each hole's outline. */
const OUTLINE_POINTS = 120;
/** Below this, a meridian's points are taken to lie on one straight line, in mm. */
const STRAIGHT = 0.05;

/** A rolled course on the vessel's own axis: its mean surface, in the assembly's frame. */
export interface Course {
  readonly part: BuiltPart;
  readonly component: ComponentDefinition;
  /** Its lower and upper ends: [mean radius, z], in the assembly's frame, z0 < z1. */
  readonly lower: Point2;
  readonly upper: Point2;
  readonly thickness: number | null;
  /** The azimuth of its longitudinal seam, in degrees, in the assembly's frame. */
  readonly seam: number;
  readonly openings: readonly Hole[];
  /** What was found on the way and is worth a note: a knuckle not developed, a hole across the seam. */
  readonly notes: readonly string[];
}

/** An opening unrolled with its course. */
export interface Hole {
  readonly placed: Placed;
  readonly mark: string;
  /** Where its axis meets the mean surface: degrees from the seam round the course, and z. */
  readonly azimuth: number;
  readonly z: number;
  /** Its outline on the mean surface: degrees round from the seam, and z, closed. */
  readonly outline: readonly (readonly [number, number])[];
}

/** A course laid flat, in model mm: x round from the seam, y up from its lower end, as seen from outside. */
interface Flat {
  readonly course: Course;
  /** Its boundary, closed. */
  readonly boundary: readonly Point2[];
  /**
   * Each hole's outline and centre, flat. It also carries where it is marked out from the plate's
   * edges and its extent. Those are round and up for a course; for a cone, along the arc and up the
   * slant.
   */
  readonly holes: readonly {
    readonly hole: Hole;
    readonly outline: readonly Point2[];
    readonly centre: Point2;
    readonly marked: Point2;
    readonly extent: Point2;
  }[];
  readonly box: { readonly x0: number; readonly x1: number; readonly y0: number; readonly y1: number };
  /** Flattens a point of the mean surface, given as degrees from the seam and z. */
  readonly at: (degreesFromSeam: number, z: number) => Point2;
  /** For a cone: the sector's radii and angle. */
  readonly sector?: { readonly outer: number; readonly inner: number; readonly degrees: number };
}

/**
 * Every rolled course of the vessel's run, bottom to top, with its seam and its holes on the mean
 * surface. Exported so the figures on the sheet can be checked against the geometry.
 */
export function coursesOf(definition: AssemblyDefinition, model: AssemblyModel): { courses: Course[]; skipped: string[] } {
  const drawn = drawnParts(model);
  const { placed, markOf } = openingsOf(definition, drawn);
  const byId = new Map(definition.components.map((c) => [c.id, c]));
  const skipped: string[] = [];
  const walls: { part: BuiltPart; component: ComponentDefinition; lower: Point2; upper: Point2; notes: string[] }[] = [];
  for (const part of drawn) {
    if (!DEVELOPED.has(part.kind) || !part.meridian) continue;
    const component = byId.get(part.componentId);
    if (!component) continue;
    if (part.transform.turn) {
      skipped.push(`${part.name}: after a pipe bend, off the vessel's axis — not developed`);
      continue;
    }
    if (component.dimensions.cone_axis_offset) {
      skipped.push(`${part.name}: an offset cone is not a surface of revolution about the vessel axis — not developed`);
      continue;
    }
    // The longest straight run of the meridian is what is rolled. A cone's knuckle or flare is
    // formed, so it is left out of the development and given a note instead.
    const meridian = part.meridian.map((q) => {
      const p = toAssembly([q[0], 0, q[1]], part.transform);
      return [q[0], p[2]] as Point2;
    });
    const run = longestStraight(meridian);
    if (!run) {
      skipped.push(`${part.name}: no straight run in its meridian — not developed`);
      continue;
    }
    const [a, b] = run[0][1] <= run[1][1] ? run : [run[1], run[0]];
    const notes: string[] = [];
    const total = meridian.reduce((s, q, i) => (i === 0 ? 0 : s + Math.hypot(q[0] - meridian[i - 1]![0], q[1] - meridian[i - 1]![1])), 0);
    const straight = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (total - straight > 1) notes.push(`${part.name}: its knuckle or flare is formed, not rolled — the development is of its conical part only`);
    walls.push({ part, component, lower: a, upper: b, notes });
  }
  walls.sort((p, q) => p.lower[1] - q.lower[1]);

  // A seam's obstacles are of two kinds. The first is the course's own openings, each taking the
  // angle it covers plus a degree. The second is the seam of the course welded below it, kept two
  // plate thicknesses clear of it either way.
  const courses: Course[] = [];
  let below: { seam: number; top: number; radius: number; thickness: number } | null = null;
  for (const wall of walls) {
    const thickness = wall.component.dimensions.thickness ?? null;
    const holes = placed.filter((p) => p.host.componentId === wall.part.componentId);
    const radius = (wall.lower[0] + wall.upper[0]) / 2;
    const obstacles = holes
      .map((p) => {
        const rho = Math.hypot(p.origin[0], p.origin[1]);
        if (rho < 1) return null;
        return { azimuth: degrees(Math.atan2(p.origin[1], p.origin[0])), half: degrees(Math.asin(Math.min(1, p.opening.radius / rho))) + 1 };
      })
      .filter((o): o is { azimuth: number; half: number } => o !== null);
    const adjoining = below !== null && Math.abs(below.top - wall.lower[1]) < 1;
    if (adjoining && below) {
      const clear = 2 * Math.max(below.thickness, thickness ?? 0);
      obstacles.push({ azimuth: below.seam, half: degrees(clear / Math.min(below.radius, radius)) + 1 });
    }
    const seam = seamClearOf(obstacles);
    const course: Course = {
      part: wall.part,
      component: wall.component,
      lower: wall.lower,
      upper: wall.upper,
      thickness,
      seam,
      openings: [],
      notes: wall.notes,
    };
    const unrolled = holes.map((p) => holeOn(course, p, markOf(p.component.name)));
    const notes = [...wall.notes];
    unrolled.forEach((h, i) => {
      if (h === null) notes.push(`${markOf(holes[i]!.component.name)}: its hole does not meet ${wall.part.name}'s mean surface all round — not developed`);
    });
    courses.push({ ...course, openings: unrolled.filter((h): h is Hole => h !== null), notes });
    below = { seam, top: wall.upper[1], radius: wall.upper[0], thickness: thickness ?? 0 };
  }
  return { courses, skipped };
}

/**
 * The sheet of developments. Throws {@link DrawingError} if the vessel has no rolled course, rather
 * than answering with an empty sheet.
 */
export function shellDevelopment(
  definition: AssemblyDefinition,
  model: AssemblyModel,
  _kernel: GeometryKernel,
  options: DrawingOptions = {}
): string {
  const { courses, skipped } = coursesOf(definition, model);
  if (courses.length === 0) throw new DrawingError('The vessel has no cylindrical or conical course: nothing to develop');
  const flats = courses.map(flatten);

  // ---------------------------------------------------------------- sheet, scale and shelves
  // Upper courses go on upper shelves, as they stand in the vessel. A shelf takes developments left
  // to right until the next would not fit.
  const order = [...flats].reverse();
  const layout = (sheet: SheetSize, scale: number) => {
    const areaW = sheet.width - LEFT_MARGIN - MARGIN - RIGHT_COLUMN;
    const areaH = sheet.height - 2 * MARGIN;
    const shelves: { items: { flat: Flat; x: number }[]; height: number }[] = [];
    let current: { items: { flat: Flat; x: number }[]; height: number; width: number } | null = null;
    for (const flat of order) {
      const w = (flat.box.x1 - flat.box.x0) / scale + ROOM_LEFT + ROOM_RIGHT;
      const h = (flat.box.y1 - flat.box.y0) / scale + ROOM_TOP + ROOM_BOTTOM;
      if (w > areaW) return null;
      if (current === null || current.width + w > areaW) {
        current = { items: [], height: 0, width: 0 };
        shelves.push(current);
      }
      current.items.push({ flat, x: current.width });
      current.width += w;
      current.height = Math.max(current.height, h);
    }
    const used = shelves.reduce((s, shelf) => s + shelf.height, 0);
    return used <= areaH ? { shelves, slackH: areaH - used } : null;
  };
  let chosen: { sheet: SheetSize; scale: number; shelves: { items: { flat: Flat; x: number }[]; height: number }[]; slackH: number } | null = null;
  for (const sheet of SHEETS) {
    const scale = SCALES.find((n) => layout(sheet, n) !== null);
    if (scale !== undefined && (scale <= PREFERRED_SCALE || sheet.name === 'A0')) {
      chosen = { sheet, scale, ...layout(sheet, scale)! };
      break;
    }
  }
  if (!chosen) throw new DrawingError(`${flats.length} developments do not fit an A0 sheet at 1:${SCALES[SCALES.length - 1]}`);
  const { sheet, scale, shelves, slackH } = chosen;

  const page = new Page();
  const { out, line, text } = page;
  const frameX = LEFT_MARGIN;
  const frameY = MARGIN;
  const frameW = sheet.width - LEFT_MARGIN - MARGIN;
  const frameH = sheet.height - 2 * MARGIN;
  const columnX = frameX + frameW - RIGHT_COLUMN;
  out.push(`<rect x="${frameX}" y="${frameY}" width="${frameW}" height="${frameH}" class="frame"/>`);
  line(columnX, frameY, columnX, frameY + frameH, 'cellLine');

  // The slack is shared between the shelves, so the developments do not huddle at the top.
  const gap = slackH / (shelves.length + 1);
  let shelfY = frameY + gap;
  for (const shelf of shelves) {
    const shelfW = shelf.items.reduce((s, i) => s + (i.flat.box.x1 - i.flat.box.x0) / scale + ROOM_LEFT + ROOM_RIGHT, 0);
    const offsetX = frameX + (columnX - frameX - shelfW) / 2;
    for (const { flat, x } of shelf.items) {
      const left = offsetX + x + ROOM_LEFT;
      const top = shelfY + ROOM_TOP;
      drawFlat(page, flat, scale, left, top);
    }
    shelfY += shelf.height + gap;
  }

  // ---------------------------------------------------------------- marking-out table
  const rows = flats.flatMap((f) => f.holes.map((h) => ({ flat: f, ...h })));
  const tableX = columnX + 5;
  const tableY = frameY + 8;
  const titleY = frameY + frameH - TITLE_BLOCK;
  const notesY = titleY - NOTES;
  const fit = Math.max(0, Math.floor((notesY - tableY - 12) / ROW));
  if (rows.length > 0) {
    text(tableX, tableY - 1.5, 'MARKING OUT', { size: 3.2, bold: true });
    const cols = [0, 16, 40, 66, 98, 136] as const;
    const header = ['MARK', 'COURSE', 'ROUND', 'UP', 'TRUE SHAPE', 'CUT Ø'];
    const tw = RIGHT_COLUMN - 10;
    out.push(`<rect x="${tableX}" y="${tableY}" width="${tw}" height="${(Math.min(rows.length, fit) + 1) * ROW}" class="cell"/>`);
    header.forEach((h, i) => text(tableX + cols[i] + 1.5, tableY + 4.8, h, { size: 2.4, bold: true }));
    rows.slice(0, fit).forEach((r, i) => {
      const y = tableY + (i + 1) * ROW;
      line(tableX, y, tableX + tw, y, 'cellLine');
      const cells = [
        r.hole.mark,
        tagOrName(r.flat.course.part.name),
        fmt(r.marked[0]),
        fmt(r.marked[1]),
        `${fmt(r.extent[0])} × ${fmt(r.extent[1])}`,
        fmt(2 * r.hole.placed.opening.radius),
      ];
      cells.forEach((c, k) => text(tableX + cols[k] + 1.5, y + 4.8, c, { size: 2.5 }));
    });
    if (rows.length > fit) text(tableX, tableY + (fit + 1) * ROW + 4, `… and ${rows.length - fit} more`, { size: 2.4 });
  }

  // ---------------------------------------------------------------- notes and title block
  const generated = [
    'Dimensions in mm. Developed on the mean diameter, seen from outside; ROUND from the seam edge, UP from the lower edge — on a cone, along the arc and up the slant.',
    'Holes are drawn to their true shape on the mean surface; TRUE SHAPE is its extent flat, CUT Ø the hole bored square to its axis.',
    "Longitudinal seams are kept clear of openings and away from the seam of the course below.",
    'Generated from the vessel definition: not for construction until checked and approved.',
    ...courses.flatMap((c) => c.notes),
    ...skipped,
  ];
  page.notes(columnX + 5, notesY, generated);
  page.titleBlock(columnX, titleY, 'SHELL DEVELOPMENT', `1:${scale}`, sheet, options);
  return page.document(sheet, `${options.title ?? 'Vessel'} — shell development`);
}

/** One development: its boundary, its seam edges, azimuth marks, holes, dimensions and caption. */
function drawFlat(page: Page, flat: Flat, scale: number, left: number, top: number): void {
  const { out, line, text } = page;
  const { x0, x1, y0, y1 } = flat.box;
  const X = (x: number) => left + (x - x0) / scale;
  const Y = (y: number) => top + (y1 - y) / scale;
  const P = (q: Point2) => `${X(q[0]).toFixed(2)},${Y(q[1]).toFixed(2)}`;
  const course = flat.course;
  const [r0, z0] = course.lower;
  const [r1, z1] = course.upper;

  out.push(`<path d="M${flat.boundary.map(P).join('L')}Z" class="visible"/>`);
  // The assembly's quarter azimuths along the upper edge, so the plate is set the right way round.
  for (const a of [0, 90, 180, 270]) {
    const from = (((a - course.seam) % 360) + 360) % 360;
    if (from < 0.5 || from > 359.5) continue;
    const [lo, hi] = [flat.at(from, z0), flat.at(from, z1)];
    out.push(`<line x1="${X(lo[0]).toFixed(2)}" y1="${Y(lo[1]).toFixed(2)}" x2="${X(hi[0]).toFixed(2)}" y2="${Y(hi[1]).toFixed(2)}" class="centre"/>`);
    text(X(hi[0]), Y(hi[1]) - 2, `${a}°`, { anchor: 'middle', size: 2.4 });
  }
  // The seam's two edges.
  const seamAt = (d: number) => flat.at(d, z1);
  for (const d of [0, 360]) {
    const q = seamAt(d);
    text(X(q[0]), Y(q[1]) - 6, d === 0 ? `SEAM ${fmt(course.seam)}°` : '', { anchor: d === 0 ? 'start' : 'end', size: 2.4, bold: true });
  }

  for (const { hole, outline, centre } of flat.holes) {
    out.push(`<path d="M${outline.map(P).join('L')}Z" class="visible"/>`);
    const xs = outline.map((q) => q[0]);
    const ys = outline.map((q) => q[1]);
    const halfW = (Math.max(...xs) - Math.min(...xs)) / 2 / scale + 1.5;
    const halfH = (Math.max(...ys) - Math.min(...ys)) / 2 / scale + 1.5;
    const [cx, cy] = [X(centre[0]), Y(centre[1])];
    line(cx - halfW, cy, cx + halfW, cy, 'centre');
    line(cx, cy - halfH, cx, cy + halfH, 'centre');
    text(cx + halfW * 0.7 + 1, cy - halfH * 0.7 - 1, hole.mark, { size: 2.8, bold: true });
  }

  // The overall size: the length along the lower edge for a course, the chord across for a cone.
  const bottom = Y(y0) + 6;
  if (!flat.sector) {
    out.push(`<line x1="${X(x0).toFixed(2)}" y1="${bottom.toFixed(2)}" x2="${X(x1).toFixed(2)}" y2="${bottom.toFixed(2)}" class="dim both"/>`);
    text((X(x0) + X(x1)) / 2, bottom - 1.2, `${fmt(x1 - x0)} = π × ${fmt(2 * r0)}`, { anchor: 'middle', size: 2.8 });
    const dimX = X(x0) - 6;
    out.push(`<line x1="${dimX.toFixed(2)}" y1="${Y(y0).toFixed(2)}" x2="${dimX.toFixed(2)}" y2="${Y(y1).toFixed(2)}" class="dim both"/>`);
    text(dimX - 1.2, (Y(y0) + Y(y1)) / 2, fmt(y1 - y0), { anchor: 'middle', size: 2.8, rotate: true });
  } else {
    const { outer, inner, degrees: angle } = flat.sector;
    text((X(x0) + X(x1)) / 2, bottom - 1.2, `R ${fmt(outer)} / R ${fmt(inner)}, ${angle.toFixed(1)}°`, { anchor: 'middle', size: 2.8 });
  }

  const wall = course.thickness !== null ? ` × ${String(course.thickness)}` : '';
  const what = r0 === r1 ? `Ø${fmt(2 * r0)} mean${wall}` : `Ø${fmt(2 * r0)} / Ø${fmt(2 * r1)} mean${wall}, ${fmt(Math.hypot(r1 - r0, z1 - z0))} slant`;
  text((X(x0) + X(x1)) / 2, Y(y0) + 13, `${tagOrName(course.part.name)} — ${course.part.name.replace(/^\S+\s*/, '') || course.part.kind.replace(/_/g, ' ')}`, {
    anchor: 'middle',
    size: 3.2,
    bold: true,
  });
  text((X(x0) + X(x1)) / 2, Y(y0) + 17.5, `${what}  1:${scale}`, { anchor: 'middle', size: 2.6 });
}

/** A course laid flat: a rectangle for a cylinder, an annular sector for a cone. */
function flatten(course: Course): Flat {
  const [r0, z0] = course.lower;
  const [r1, z1] = course.upper;
  let at: (deg: number, z: number) => Point2;
  let measure: (deg: number, z: number) => Point2;
  let sector: Flat['sector'];
  if (Math.abs(r1 - r0) < STRAIGHT) {
    const r = (r0 + r1) / 2;
    at = (deg, z) => [(r * deg * Math.PI) / 180, z - z0];
    measure = at;
  } else {
    // A cone unrolls about its apex: a point at radius r is r/sin α from it, and the course's 360°
    // closes up to 360°·sin α. Widening upward, the apex is below and the large end is the outer
    // arc above; narrowing upward, the other way about. Either way it is seen from outside.
    const slant = Math.hypot(r1 - r0, z1 - z0);
    const sin = Math.abs(r1 - r0) / slant;
    const total = 360 * sin;
    const up = r1 > r0 ? 1 : -1;
    const rOf = (z: number) => r0 + ((r1 - r0) * (z - z0)) / (z1 - z0);
    at = (deg, z) => {
      const rho = rOf(z) / sin;
      const psi = ((deg * sin - total / 2) * Math.PI) / 180;
      return [rho * Math.sin(psi), up * rho * Math.cos(psi)];
    };
    // Marked out on a sector, a point is found along the arc through it from the seam edge, and up
    // the slant from the lower edge. Those are the two lengths a tape can take on the plate.
    measure = (deg, z) => {
      const rho = rOf(z) / sin;
      return [(rho * deg * sin * Math.PI) / 180, Math.abs(rho - r0 / sin)];
    };
    sector ={ outer: Math.max(r0, r1) / sin, inner: Math.min(r0, r1) / sin, degrees: total };
  }
  const steps = 180;
  const boundary: Point2[] = [];
  for (let i = 0; i <= steps; i++) boundary.push(at((360 * i) / steps, z0));
  for (let i = steps; i >= 0; i--) boundary.push(at((360 * i) / steps, z1));
  const holes = course.openings.map((hole) => {
    const measured = hole.outline.map(([d, z]) => measure(d, z));
    const xs = measured.map((q) => q[0]);
    const ys = measured.map((q) => q[1]);
    return {
      hole,
      outline: hole.outline.map(([d, z]) => at(d, z)),
      centre: at(hole.azimuth, hole.z),
      marked: measure(hole.azimuth, hole.z),
      extent: [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)] as Point2,
    };
  });
  const all = [...boundary, ...holes.flatMap((h) => h.outline)];
  const xs = all.map((q) => q[0]);
  const ys = all.map((q) => q[1]);
  return {
    course,
    boundary,
    holes,
    box: { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) },
    at,
    ...(sector ? { sector } : {}),
  };
}

/**
 * An opening's hole on its course's mean surface. Each generator of the hole's bore, at one angle
 * round its axis, is followed in from outside until it meets that surface. The bore may be a cone,
 * as a leaning boss's is. Returns null if some generator never meets the surface, which happens to
 * a hole that runs off the course's end.
 */
function holeOn(course: Course, placed: Placed, mark: string): Hole | null {
  const [r0, z0] = course.lower;
  const [r1, z1] = course.upper;
  const rOf = (z: number) => r0 + ((r1 - r0) * (z - z0)) / (z1 - z0);
  const a = placed.axis;
  const o = placed.origin;
  const { radius, taper, insideRadius, depth } = placed.opening;
  const across1 = unit(Math.abs(a[2]) < 0.9 ? cross(a, [0, 0, 1]) : cross(a, [1, 0, 0]));
  const across2 = cross(a, across1);
  const thickness = course.thickness ?? 0;
  // Radius at s along the axis (s < 0 inward). With taper, it grows as it goes in. With an inside
  // radius but no taper, the bore changes between the two surfaces, and the mean is taken.
  const bore = (s: number) =>
    taper !== undefined ? radius - taper * s : insideRadius !== undefined ? (radius + insideRadius) / 2 : radius;
  const meet = (point: (s: number) => Vec3): Vec3 | null => {
    const f = (s: number) => {
      const p = point(s);
      return Math.hypot(p[0], p[1]) - rOf(p[2]);
    };
    const reach = depth + thickness + radius;
    const n = 400;
    let prev = reach;
    let fPrev = f(prev);
    for (let i = 1; i <= n; i++) {
      const s = reach - (2 * reach * i) / n;
      const fs = f(s);
      if (fPrev > 0 && fs <= 0) {
        let [hi, lo] = [prev, s];
        for (let k = 0; k < 60; k++) {
          const mid = (hi + lo) / 2;
          if (f(mid) > 0) hi = mid;
          else lo = mid;
        }
        return point((hi + lo) / 2);
      }
      prev = s;
      fPrev = fs;
    }
    return null;
  };
  const centre = meet((s) => [o[0] + s * a[0], o[1] + s * a[1], o[2] + s * a[2]]);
  if (!centre) return null;
  const outline: [number, number][] = [];
  const reference = degrees(Math.atan2(centre[1], centre[0]));
  const fromSeam = (p: Vec3) => {
    // Round from the seam. A point is taken near its hole's centre, never a turn away, so an
    // outline that crosses the seam stays one closed curve, and sticks out past the plate's edge.
    const d = degrees(Math.atan2(p[1], p[0]));
    const centreFrom = wrap360(reference - course.seam);
    return centreFrom + wrap180(d - reference);
  };
  for (let i = 0; i < OUTLINE_POINTS; i++) {
    const phi = (2 * Math.PI * i) / OUTLINE_POINTS;
    const p = meet((s) => {
      const r = bore(s);
      const c = Math.cos(phi) * r;
      const k = Math.sin(phi) * r;
      return [
        o[0] + s * a[0] + c * across1[0] + k * across2[0],
        o[1] + s * a[1] + c * across1[1] + k * across2[1],
        o[2] + s * a[2] + c * across1[2] + k * across2[2],
      ];
    });
    if (!p || p[2] < z0 - 1e-6 || p[2] > z1 + 1e-6) return null;
    outline.push([fromSeam(p), p[2]]);
  }
  return { placed, mark, azimuth: fromSeam(centre), z: centre[2], outline };
}

/** The seam's azimuth: 0 unless an obstacle reaches it, then mid-way across the widest gap between them. */
export function seamClearOf(obstacles: readonly { readonly azimuth: number; readonly half: number }[]): number {
  if (obstacles.length === 0) return 0;
  const reaches = obstacles.some((o) => Math.abs(wrap180(o.azimuth)) < o.half);
  if (!reaches) return 0;
  // Gaps are taken between the obstacles' edges, so a wide opening next to a narrow one is cleared
  // by its whole width, not just by its centre.
  const sorted = [...obstacles].sort((p, q) => wrap360(p.azimuth) - wrap360(q.azimuth));
  let best = { gap: -Infinity, middle: 0 };
  sorted.forEach((o, i) => {
    const next = sorted[(i + 1) % sorted.length]!;
    const start = wrap360(o.azimuth) + o.half;
    let end = wrap360(next.azimuth) - next.half;
    if (i + 1 >= sorted.length) end += 360;
    const gap = end - start;
    if (gap > best.gap + 1e-9) best = { gap, middle: wrap360(start + gap / 2) };
  });
  return Math.round(best.middle * 10) / 10;
}

/** The longest run of consecutive meridian points on one straight line, as its two ends. */
function longestStraight(meridian: readonly Point2[]): [Point2, Point2] | null {
  let best: [Point2, Point2] | null = null;
  let bestLength = 0;
  for (let i = 0; i + 1 < meridian.length; i++) {
    let j = i + 1;
    while (j + 1 < meridian.length && offLine(meridian[i]!, meridian[j + 1]!, meridian.slice(i + 1, j + 1)) < STRAIGHT) j++;
    const length = Math.hypot(meridian[j]![0] - meridian[i]![0], meridian[j]![1] - meridian[i]![1]);
    if (length > bestLength) {
      bestLength = length;
      best = [meridian[i]!, meridian[j]!];
    }
  }
  return best && bestLength > 1 ? best : null;
}

function offLine(a: Point2, b: Point2, between: readonly Point2[]): number {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len === 0) return Infinity;
  return Math.max(0, ...between.map((p) => Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len));
}

const degrees = (radians: number) => (radians * 180) / Math.PI;
const wrap360 = (d: number) => ((d % 360) + 360) % 360;
const wrap180 = (d: number) => {
  const w = wrap360(d);
  return w > 180 ? w - 360 : w;
};
const tagOrName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
