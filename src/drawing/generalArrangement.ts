// A general arrangement drawing of a vessel, as SVG on an ISO A sheet.
//
// What a fabricator gets first: the vessel's elevation, drawn from the solids by exact hidden-line
// removal; its overall and tangent-to-tangent lengths, its diameter, and where each opening stands
// along the axis; an orientation diagram looking along the axis; a nozzle schedule; and a title
// block. Everything on it is read from the built model, never typed: a dimension is a distance
// between two points the kernel built, carried through the same projection as the view, so a
// horizontal vessel and a vertical one share every line of this file.
//
// A drawing of a vessel, not general CAD (the user, 2026-12-05): no sketching, no editable views.
// It is regenerated whole whenever the definition changes.
import { solidToAssembly, toAssembly, toAssemblyVector, type AssemblyModel, type BuiltPart, type Opening } from '../assembly/buildAssembly.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../definition.ts';
import type { GeometryKernel, Point2, Projection, Solid, Vec3 } from '../kernel/GeometryKernel.ts';

export interface DrawingOptions {
  /** The vessel's name, for the title block. */
  readonly title?: string;
  /** The kernel's revision, printed in the title block so a drawing names the geometry it shows. */
  readonly revision?: string;
  /** The date printed in the title block, ISO; today when absent. */
  readonly date?: string;
}

export class DrawingError extends Error {}

/** ISO 216 A sheets, landscape, in mm. */
const SHEETS = [
  { name: 'A3', width: 420, height: 297 },
  { name: 'A2', width: 594, height: 420 },
  { name: 'A1', width: 841, height: 594 },
  { name: 'A0', width: 1189, height: 841 },
] as const;
/** ISO 5455 reduction scales, as the denominator of 1:n. */
const SCALES = [1, 2, 5, 10, 20, 25, 50, 100, 200] as const;
/** Smallest sheet first, at a scale no coarser than this; past it, the larger sheet wins. */
const PREFERRED_SCALE = 25;
/** A solid repeated more often than this is a bundle's tubes or a lattice: left out of the view. */
const MAX_REPEATS_DRAWN = 20;

/**
 * Parts swept along a helix. Exact hidden-line removal on a swept surface is ruinous — a half-pipe
 * coil alone took 285 s where the 25 other solids of the same reactor took 0.5 s — so these are
 * drawn from their mesh instead: their exact edges and their silhouette, hidden behind the shell.
 */
const SWEPT = new Set(['half_pipe_jacket']);

const LEFT_MARGIN = 20;
const MARGIN = 10;
const RIGHT_COLUMN = 190;
/** Room round the elevation for its dimensions, on paper. */
const DIMENSION_ROOM = 45;
const ROW = 7;
const TITLE_BLOCK = 56;
const NOTES = 34;
const TEXT = 3.5;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / n, a[1] / n, a[2] / n];
};
const fmt = (value: number) => String(Math.round(value));
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An opening and the part that makes it, in the assembly's frame. */
interface Placed {
  readonly part: BuiltPart;
  readonly component: ComponentDefinition;
  readonly host: BuiltPart;
  readonly opening: Opening;
  readonly origin: Vec3;
  readonly axis: Vec3;
}

/**
 * The drawing. Throws {@link DrawingError} where there is nothing to draw — no part built, or a
 * kernel without hidden-line removal — rather than answering with an empty sheet.
 */
export function generalArrangement(
  definition: AssemblyDefinition,
  model: AssemblyModel,
  kernel: GeometryKernel,
  options: DrawingOptions = {}
): string {
  if (!kernel.project) throw new DrawingError('This kernel has no hidden-line removal: no view can be drawn');
  const byId = new Map(definition.components.map((c) => [c.id, c]));
  const drawn = model.parts.filter((p) => p.status === 'drawn' && p.solids.length > 0);
  const run = drawn.filter((p) => p.hostId === null);
  if (run.length === 0) throw new DrawingError('No part of the vessel was built: nothing to draw');
  const notes: string[] = [];

  // ---------------------------------------------------------------- which way the paper looks
  // A vessel on saddles lies along its axis; its saddles stand on the ground, so "down" is the
  // way they leave the shell. Anything else stands on its axis.
  const saddle = drawn.find((p) => p.kind === 'saddle_support' && p.mount);
  const axisDir: Vec3 = [0, 0, 1];
  let right: Vec3;
  let up: Vec3;
  if (saddle?.mount) {
    const out = toAssemblyVector(saddle.mount.axis, saddle.transform);
    const down = unit([out[0], out[1], 0]);
    right = axisDir;
    up = [-down[0], -down[1], -down[2]];
  } else {
    right = [1, 0, 0];
    up = axisDir;
  }
  const horizontal = saddle !== undefined;
  // The camera sits on the side paper-right × paper-up points to.
  const towards = cross(right, up);
  const onPaper = (p: Vec3): Point2 => [dot(p, right), dot(p, up)];
  /** Along the vessel's axis, and across it, in model mm. */
  const along = (p: Vec3) => dot(p, axisDir);

  // The widest course: what the diameter is dimensioned on and what hides a coil's far side.
  const courses = run.filter((p) => (p.kind === 'cylindrical_shell' || p.kind === 'pipe_segment') && !p.transform.turn);
  const shell = courses
    .map((p) => ({ part: p, component: byId.get(p.componentId)! }))
    .filter(({ component }) => typeof component.dimensions.inside_diameter === 'number')
    .sort((a, b) => b.component.dimensions.inside_diameter! - a.component.dimensions.inside_diameter!)[0];
  const insideDiameter = shell?.component.dimensions.inside_diameter;
  const outsideRadius = insideDiameter !== undefined ? insideDiameter / 2 + (shell!.component.dimensions.thickness ?? 0) : undefined;

  // ---------------------------------------------------------------- the elevation, from the solids
  const solids: Solid[] = [];
  const swept: { part: BuiltPart; solid: Solid }[] = [];
  let leftOut = 0;
  for (const part of drawn) {
    part.solids.forEach((solid, index) => {
      const repeats = part.copies?.[index] ?? [];
      if (repeats.length > MAX_REPEATS_DRAWN) {
        leftOut += repeats.length + 1;
        return;
      }
      for (const offset of [[0, 0, 0] as Vec3, ...repeats]) {
        const moved = offset.some((x) => x !== 0) ? kernel.translate(solid, offset) : solid;
        const placedSolid = solidToAssembly(kernel, moved, part.transform);
        if (SWEPT.has(part.kind)) swept.push({ part, solid: placedSolid });
        else solids.push(placedSolid);
      }
    });
  }
  if (leftOut > 0) notes.push(`${leftOut} repeated solids (tubes and the like) are not drawn in the elevation.`);
  const bounds = [...solids, ...swept.map((s) => s.solid)].map((s) => kernel.bounds(s));
  const lo: Vec3 = [0, 1, 2].map((i) => Math.min(...bounds.map((b) => b.min[i]!))) as unknown as Vec3;
  const hi: Vec3 = [0, 1, 2].map((i) => Math.max(...bounds.map((b) => b.max[i]!))) as unknown as Vec3;
  const diagonal = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const exact: Projection = solids.length > 0 ? kernel.project(solids, towards, right, Math.max(diagonal * 2e-4, 0.05)) : { visible: [], hidden: [] };
  const across = horizontal ? up : right;
  const meshed = swept.map(({ solid }) => fromMesh(kernel, solid, towards, right, up, across, outsideRadius ?? 0, Math.max(diagonal * 5e-4, 0.1)));
  const view: Projection = {
    visible: [...exact.visible, ...meshed.flatMap((m) => m.visible)],
    hidden: [...exact.hidden, ...meshed.flatMap((m) => m.hidden)],
  };
  for (const name of new Set(swept.map((s) => s.part.name)))
    notes.push(`${name}: drawn from its mesh, not by exact hidden-line removal.`);
  const all = [...view.visible, ...view.hidden].flat();
  const [u0, u1] = [Math.min(...all.map((p) => p[0])), Math.max(...all.map((p) => p[0]))];
  const [v0, v1] = [Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[1]))];

  // ---------------------------------------------------------------- what is measured
  const tangentLines = run
    .filter((p) => p.tangentLine !== undefined && !p.transform.turn)
    .map((p) => along(toAssembly([0, 0, p.tangentLine!], p.transform)))
    .sort((a, b) => a - b);
  const datum = tangentLines.length > 0 ? tangentLines[0]! : along(lo);
  const datumName = tangentLines.length > 0 ? (horizontal ? 'left TL' : 'bottom TL') : horizontal ? 'left end' : 'bottom';

  const placed: Placed[] = [];
  for (const host of drawn) {
    for (const opening of host.openings) {
      const part = drawn.find((p) => p.componentId === opening.componentId);
      const component = byId.get(opening.componentId);
      if (!part || !component) continue;
      placed.push({
        part,
        component,
        host,
        opening,
        origin: toAssembly(opening.frame.origin, host.transform),
        axis: unit(toAssemblyVector(opening.frame.axis, host.transform)),
      });
    }
  }
  placed.sort((a, b) => definition.components.indexOf(a.component) - definition.components.indexOf(b.component));
  const onAxis = (p: Placed) => Math.abs(dot(p.axis, axisDir)) > 0.7;
  // A name that starts with a tag keeps it; any other opening is given the next free N-number, in
  // definition order, and its whole name becomes its service.
  const taken = new Set(placed.map((p) => tagOf(p.component.name)).filter((t): t is string => t !== null));
  const marks = new Map<string, string>();
  let next = 1;
  for (const p of placed) {
    let mark = tagOf(p.component.name);
    if (mark === null) {
      while (taken.has(`N${next}`)) next++;
      mark = `N${next}`;
      taken.add(mark);
    }
    marks.set(p.component.name, mark);
  }
  const markOf = (name: string) => marks.get(name) ?? name;
  const serviceOf = (p: Placed) => {
    const name = p.component.name;
    const tag = tagOf(name);
    return (tag === null ? name : name.slice(tag.length).trim()) || p.component.kind.replace(/_/g, ' ');
  };

  // ---------------------------------------------------------------- sheet and scale
  const extentU = u1 - u0;
  const extentV = v1 - v0;
  const scheduleRows = placed.length + 1;
  const choose = () => {
    for (const sheet of SHEETS) {
      const innerWidth = sheet.width - LEFT_MARGIN - MARGIN;
      const innerHeight = sheet.height - 2 * MARGIN;
      const areaWidth = innerWidth - RIGHT_COLUMN - 2 * DIMENSION_ROOM;
      const areaHeight = innerHeight - 2 * DIMENSION_ROOM;
      const column = innerHeight - TITLE_BLOCK - NOTES - scheduleRows * ROW - 16;
      if (column < 90) continue;
      const scale = SCALES.find((n) => extentU / n <= areaWidth && extentV / n <= areaHeight);
      if (scale !== undefined && (scale <= PREFERRED_SCALE || sheet.name === 'A0')) return { sheet, scale, column: Math.min(column, RIGHT_COLUMN - 10) };
    }
    return null;
  };
  const chosen = choose();
  if (!chosen) throw new DrawingError(`The vessel, ${fmt(extentU)} × ${fmt(extentV)} mm, does not fit an A0 sheet at 1:${SCALES[SCALES.length - 1]}`);
  const { sheet, scale, column: orientationSide } = chosen;
  const W = sheet.width;
  const H = sheet.height;
  const frameX = LEFT_MARGIN;
  const frameY = MARGIN;
  const frameW = W - LEFT_MARGIN - MARGIN;
  const frameH = H - 2 * MARGIN;
  const columnX = frameX + frameW - RIGHT_COLUMN;

  // The elevation, centred in what the right column leaves; paper y runs down, model v up.
  const areaX = frameX + DIMENSION_ROOM;
  const areaW = columnX - DIMENSION_ROOM - areaX;
  const cx = areaX + areaW / 2;
  const cy = frameY + frameH / 2;
  const um = (u0 + u1) / 2;
  const vm = (v0 + v1) / 2;
  const X = (u: number) => cx + (u - um) / scale;
  const Y = (v: number) => cy - (v - vm) / scale;
  const P = (p: Point2) => `${X(p[0]).toFixed(2)},${Y(p[1]).toFixed(2)}`;
  const path = (lines: readonly (readonly Point2[])[]) => lines.map((l) => 'M' + l.map(P).join('L')).join('');

  const out: string[] = [];
  const line = (x1: number, y1: number, x2: number, y2: number, cls: string) =>
    out.push(`<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}" class="${cls}"/>`);
  const text = (x: number, y: number, value: string, opts: { size?: number; anchor?: 'start' | 'middle' | 'end'; rotate?: boolean; bold?: boolean } = {}) =>
    out.push(
      `<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" font-size="${opts.size ?? TEXT}" text-anchor="${opts.anchor ?? 'start'}"${opts.bold ? ' font-weight="bold"' : ''}${
        opts.rotate ? ` transform="rotate(-90 ${x.toFixed(2)} ${y.toFixed(2)})"` : ''
      }>${esc(value)}</text>`
    );

  // ---------------------------------------------------------------- frame and views
  out.push(`<rect x="${frameX}" y="${frameY}" width="${frameW}" height="${frameH}" class="frame"/>`);
  out.push(`<path d="${path(view.hidden)}" class="hidden"/>`);
  out.push(`<path d="${path(view.visible)}" class="visible"/>`);
  // The vessel's axis, a chain line past both ends.
  const axisAt = (s: number): Point2 => onPaper([axisDir[0] * s, axisDir[1] * s, axisDir[2] * s]);
  const [a0, a1] = [axisAt(along(lo) - 8 * scale), axisAt(along(hi) + 8 * scale)];
  line(X(a0[0]), Y(a0[1]), X(a1[0]), Y(a1[1]), 'centre');

  /** A point on the axis at station `s`, moved across it by `r` towards paper-right or paper-up. */
  const station = (s: number, r: number): Point2 => {
    const p = axisAt(s);
    return horizontal ? [p[0], p[1] + r] : [p[0] + r, p[1]];
  };
  /** A linear dimension between two stations, drawn `offset` mm of paper outside the vessel. */
  const axialDimension = (s1: number, s2: number, side: -1 | 1, offset: number, label: string) => {
    const edge = horizontal ? (side < 0 ? Y(v0) : Y(v1)) : side < 0 ? X(u0) : X(u1);
    const at = edge + (horizontal ? -side : side) * offset;
    const [p1, p2] = [station(s1, 0), station(s2, 0)];
    if (horizontal) {
      const [x1, x2] = [X(p1[0]), X(p2[0])];
      line(x1, Y(p1[1]), x1, at, 'thin');
      line(x2, Y(p2[1]), x2, at, 'thin');
      line(x1, at, x2, at, 'dim');
      text((x1 + x2) / 2, at - 1.2, label, { anchor: 'middle' });
    } else {
      const [y1, y2] = [Y(p1[1]), Y(p2[1])];
      line(at - side * offset, y1, at, y1, 'thin');
      line(at - side * offset, y2, at, y2, 'thin');
      line(at, y1, at, y2, 'dim');
      text(at - 1.2, (y1 + y2) / 2, label, { anchor: 'middle', rotate: true });
    }
  };
  // Overall, then tangent to tangent, on the far side from the nozzles' ordinates.
  axialDimension(along(lo), along(hi), -1, 26, `${fmt(along(hi) - along(lo))} overall`);
  if (tangentLines.length >= 2) {
    const [t0, t1] = [tangentLines[0]!, tangentLines[tangentLines.length - 1]!];
    axialDimension(t0, t1, -1, 14, `${fmt(t1 - t0)} TL-TL`);
    for (const t of [t0, t1]) {
      const [p, q] = [station(t, -(outsideRadius ?? 0) - 4 * scale), station(t, (outsideRadius ?? 0) + 4 * scale)];
      line(X(p[0]), Y(p[1]), X(q[0]), Y(q[1]), 'centre');
    }
    const label = station(t0, (outsideRadius ?? 0) + 5 * scale);
    text(X(label[0]) + (horizontal ? 1 : 1), Y(label[1]) - 1, 'TL', { size: 2.5 });
  }

  // The inside diameter, across the widest course at its middle.
  if (shell && insideDiameter !== undefined) {
    const s0 = along(toAssembly([0, 0, 0], shell.part.transform));
    const length = shell.component.dimensions.course_length ?? 0;
    const s = s0 + (shell.part.transform.flipped ? -length : length) * 0.35;
    const [p, q] = [station(s, -insideDiameter / 2), station(s, insideDiameter / 2)];
    out.push(`<line x1="${X(p[0]).toFixed(2)}" y1="${Y(p[1]).toFixed(2)}" x2="${X(q[0]).toFixed(2)}" y2="${Y(q[1]).toFixed(2)}" class="dim both"/>`);
    text((X(p[0]) + X(q[0])) / 2 + (horizontal ? 1.5 : 0), (Y(p[1]) + Y(q[1])) / 2 - 1.2, `ID ${fmt(insideDiameter)}`, {
      anchor: horizontal ? 'start' : 'middle',
    });
  }

  // Where each opening on a course stands, as ordinates from the datum on the other side.
  const ordinates = placed.filter((p) => !onAxis(p)).map((p) => ({ p, s: along(p.origin) }));
  if (ordinates.length > 0) {
    const side = 1;
    const edge = horizontal ? Y(v1) : X(u1);
    const at = edge + (horizontal ? -side : side) * 16;
    const zero = station(datum, (outsideRadius ?? 0) + 1.5 * scale);
    const paperOf = (s: number) => (horizontal ? X(station(s, 0)[0]) : Y(station(s, 0)[1]));
    const datumPaper = paperOf(datum);
    if (horizontal) {
      line(datumPaper, Y(zero[1]), datumPaper, at - 3, 'thin');
      text(datumPaper, at - 4, `0 ${datumName}`, { anchor: 'middle', size: 2.5 });
    } else {
      line(X(zero[0]), datumPaper, at + 3, datumPaper, 'thin');
      text(at + 4, datumPaper + 1, `0 ${datumName}`, { size: 2.5 });
    }
    // The side the ordinates stand on, in the model: an opening pointing that way is measured from
    // its own face, any other from the shell's outline there, so no leader crosses the vessel.
    const towardsOrdinates: Vec3 = horizontal ? up : right;
    const leaderFrom = (p: Placed, s: number): number => {
      const facing = dot(p.axis, towardsOrdinates) > 0.5;
      const reachOut = facing ? dot(p.origin, towardsOrdinates) + projectionOf(p.component) : outsideRadius ?? 0;
      const q = station(s, reachOut);
      return (horizontal ? Y(q[1]) - 1.5 : X(q[0]) + 1.5);
    };
    // Openings at one station share one label; labels are pushed apart along the dimension line
    // where stations stand close — by their width where they run along it, their height across.
    const groups: { s: number; members: Placed[] }[] = [];
    for (const { p, s } of [...ordinates].sort((a, b) => a.s - b.s)) {
      const group = groups[groups.length - 1];
      if (group && Math.abs(group.s - s) < 0.5) group.members.push(p);
      else groups.push({ s, members: [p] });
    }
    const width = (label: string, size: number) => label.length * 0.55 * size;
    let last = horizontal ? datumPaper + width(`0 ${datumName}`, 2.5) / 2 : -Infinity;
    let lastHalf = 0;
    for (const { s, members } of groups) {
      const exact = paperOf(s);
      const value = `${members.map((p) => markOf(p.component.name)).join(', ')}  ${fmt(s - datum)}`;
      const half = horizontal ? width(value, 2.8) / 2 : 2;
      const along_ = horizontal ? exact : -exact;
      const placedAt = Math.max(along_, last + lastHalf + half + 1.5);
      [last, lastHalf] = [placedAt, half];
      const labelAt = horizontal ? placedAt : -placedAt;
      for (const p of members) {
        const from = leaderFrom(p, s);
        if (horizontal) line(exact, from, exact, at, 'thin');
        else line(from, exact, at, exact, 'thin');
      }
      if (horizontal) {
        line(exact, at, labelAt, at - 4, 'thin');
        text(labelAt, at - 5, value, { anchor: 'middle', size: 2.8 });
      } else {
        line(at, exact, at + 4, labelAt, 'thin');
        text(at + 5, labelAt + 1, value, { size: 2.8 });
      }
    }
  }
  text(cx, frameY + frameH - 6, `ELEVATION  1:${scale}`, { anchor: 'middle', size: 5, bold: true });

  // ---------------------------------------------------------------- orientation diagram
  const boxX = columnX + 5;
  const boxY = frameY + 5;
  const side_ = orientationSide;
  const ocx = boxX + RIGHT_COLUMN / 2 - 5;
  const ocy = boxY + side_ / 2;
  // Seen from above a vertical vessel, and from the datum end of a horizontal one with its top at
  // the top of the paper, so the diagram and the elevation agree about which way is up. Angles stay
  // the definition's own — 0° along +X, towards +Y — and each arm of the crosshair says which it is.
  const diagramUp: Vec3 = horizontal ? up : [0, 1, 0];
  const looking: Vec3 = horizontal ? axisDir : [0, 0, -1];
  const diagramRight = cross(looking, diagramUp);
  const reach = Math.max(
    outsideRadius ?? 0,
    ...placed.map((p) => {
      const r = Math.hypot(p.origin[0], p.origin[1]);
      return onAxis(p) ? r + p.opening.radius : r + projectionOf(p.component);
    })
  );
  // Openings sharing an azimuth have their marks stacked outwards, from the longest of them.
  const outermost = new Map<number, { tip: number; count: number }>();
  for (const p of placed.filter((q) => !onAxis(q))) {
    const tip = Math.hypot(p.origin[0], p.origin[1]) + projectionOf(p.component);
    const was = outermost.get(azimuth(p.axis));
    outermost.set(azimuth(p.axis), { tip: Math.max(was?.tip ?? 0, tip), count: (was?.count ?? 0) + 1 });
  }
  /** How far the crosshair's arms must run, in paper mm, to clear the vessel and every mark. */
  const armAt = (n: number) =>
    Math.max(reach / n + 14, ...[...outermost.values()].map(({ tip, count }) => tip / n + 4.5 + 8 * (count - 1) + 3.6 + 5));
  const oScale = SCALES.find((n) => armAt(n) + 8 <= (side_ - 12) / 2) ?? SCALES[SCALES.length - 1];
  const O = (p: Vec3): Point2 => [ocx + dot(p, diagramRight) / oScale, ocy - dot(p, diagramUp) / oScale];
  if (outsideRadius !== undefined && insideDiameter !== undefined) {
    out.push(`<circle cx="${ocx.toFixed(2)}" cy="${ocy.toFixed(2)}" r="${(outsideRadius / oScale).toFixed(2)}" class="visible"/>`);
    out.push(`<circle cx="${ocx.toFixed(2)}" cy="${ocy.toFixed(2)}" r="${(insideDiameter / 2 / oScale).toFixed(2)}" class="thin"/>`);
  }
  const arm = armAt(oScale);
  line(ocx - arm, ocy, ocx + arm, ocy, 'centre');
  line(ocx, ocy - arm, ocx, ocy + arm, 'centre');
  const negate = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  text(ocx + arm + 1, ocy + 1.2, `${azimuth(diagramRight)}°`, { size: 2.8 });
  text(ocx, ocy - arm - 1.5, `${azimuth(diagramUp)}°`, { size: 2.8, anchor: 'middle' });
  text(ocx - arm - 1, ocy + 1.2, `${azimuth(negate(diagramRight))}°`, { size: 2.8, anchor: 'end' });
  text(ocx, ocy + arm + 4, `${azimuth(negate(diagramUp))}°`, { size: 2.8, anchor: 'middle' });
  const stacked = new Map<number, number>();
  for (const p of placed) {
    const mark = markOf(p.component.name);
    if (onAxis(p)) {
      const [x, y] = O(p.origin);
      out.push(`<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${Math.max(p.opening.radius / oScale, 0.8).toFixed(2)}" class="visible"/>`);
      text(x + p.opening.radius / oScale + 1, y - 1, mark, { size: 2.8 });
      continue;
    }
    const radial = unit([p.axis[0], p.axis[1], 0]);
    const across: Vec3 = [-radial[1], radial[0], 0];
    const base = Math.hypot(p.origin[0], p.origin[1]);
    const tip = base + projectionOf(p.component);
    const half = p.opening.radius;
    const at = (r: number, w: number): Point2 => O([r * radial[0] + w * across[0], r * radial[1] + w * across[1], 0]);
    const outline = [at(base, -half), at(tip, -half), at(tip, half), at(base, half)];
    out.push(`<path d="M${outline.map((q) => `${q[0].toFixed(2)},${q[1].toFixed(2)}`).join('L')}" class="visible"/>`);
    const key = azimuth(p.axis);
    const before = stacked.get(key) ?? 0;
    stacked.set(key, before + 1);
    const longest = outermost.get(key)!.tip;
    const [bx, by] = at(longest + (4.5 + 8 * before) * oScale, 0);
    if (before > 0 || longest > tip) {
      const [lx, ly] = at(tip, 0);
      const [ex, ey] = at(longest + (0.9 + 8 * before) * oScale, 0);
      line(lx, ly, ex, ey, 'thin');
    }
    out.push(`<circle cx="${bx.toFixed(2)}" cy="${by.toFixed(2)}" r="3.6" class="thin"/>`);
    text(bx, by + 1, mark, { size: 2.5, anchor: 'middle' });
  }
  const lookingLabel = horizontal ? 'LOOKING FROM THE DATUM END' : 'LOOKING DOWN';
  text(ocx, boxY + side_ - 2, `ORIENTATION, ${lookingLabel}  1:${oScale}`, { anchor: 'middle', size: 3.2, bold: true });

  // ---------------------------------------------------------------- nozzle schedule
  const tableY = boxY + side_ + 6;
  const cols = [
    { title: 'Mark', width: 14 },
    { title: 'Service', width: 40 },
    { title: 'Bore', width: 18 },
    { title: 'Wall', width: 14 },
    { title: 'Proj.', width: 16 },
    { title: 'Location', width: 52 },
    { title: 'Orient.', width: 26 },
  ];
  const tableW = cols.reduce((s, c) => s + c.width, 0);
  const tableX = columnX + (RIGHT_COLUMN - tableW) / 2;
  text(tableX, tableY - 1.5, 'NOZZLE SCHEDULE', { size: 3.2, bold: true });
  const rows = [
    cols.map((c) => c.title),
    ...placed.map((p) => {
      const d = p.component.dimensions;
      const name = p.component.name;
      const service = serviceOf(p);
      const location = onAxis(p)
        ? `${fmt(Math.hypot(p.origin[0], p.origin[1]))} off axis, ${p.host.name}`
        : `${fmt(along(p.origin) - datum)} from ${datumName}`;
      const orient = onAxis(p)
        ? Math.hypot(p.origin[0], p.origin[1]) < 1
          ? 'on axis'
          : `${azimuth(p.origin)}°`
        : `${azimuth(p.axis)}°`;
      const mm = (v: number | undefined) => (v === undefined ? '—' : fmt(v));
      return [markOf(name), service, mm(d.nozzle_inside_diameter), d.nozzle_thickness === undefined ? '—' : String(d.nozzle_thickness), mm(d.nozzle_outward_projection), location, orient];
    }),
  ];
  rows.forEach((row, r) => {
    const y = tableY + r * ROW;
    out.push(`<rect x="${tableX}" y="${y}" width="${tableW}" height="${ROW}" class="${r === 0 ? 'head' : 'cell'}"/>`);
    let x = tableX;
    row.forEach((value, i) => {
      text(x + 1.2, y + ROW - 2.2, value.length > cols[i]!.width / 1.7 ? value.slice(0, Math.floor(cols[i]!.width / 1.7) - 1) + '…' : value, {
        size: 2.6,
        bold: r === 0,
      });
      x += cols[i]!.width;
      if (i < row.length - 1) line(x, y, x, y + ROW, 'cellLine');
    });
  });

  // ---------------------------------------------------------------- notes and title block
  const titleY = frameY + frameH - TITLE_BLOCK;
  const notesY = titleY - NOTES;
  const generatedNotes = [
    'Dimensions in mm. Elevations measured from the datum ' + datumName + '.',
    // From +X towards +Y is anticlockwise seen from above and clockwise seen from the datum end.
    `Orientation: 0° along +X, angles ${horizontal ? 'clockwise looking from the datum end' : 'anticlockwise looking down'}.`,
    'Generated from the vessel definition: not for construction until checked and approved.',
    ...notes,
    ...model.parts.filter((p) => p.status !== 'drawn').map((p) => `${p.name}: not drawn — ${p.message ?? p.status}`),
  ];
  text(columnX + 5, notesY + 4, 'NOTES', { size: 3.2, bold: true });
  generatedNotes.slice(0, 6).forEach((n, i) => text(columnX + 5, notesY + 9 + i * 4.2, `${i + 1}. ${n.length > 95 ? n.slice(0, 94) + '…' : n}`, { size: 2.3 }));

  const tb = { x: columnX, y: titleY, w: RIGHT_COLUMN, h: TITLE_BLOCK };
  out.push(`<rect x="${tb.x}" y="${tb.y}" width="${tb.w}" height="${tb.h}" class="frame"/>`);
  line(tb.x, tb.y + 22, tb.x + tb.w, tb.y + 22, 'cellLine');
  line(tb.x, tb.y + 34, tb.x + tb.w, tb.y + 34, 'cellLine');
  line(tb.x, tb.y + 45, tb.x + tb.w, tb.y + 45, 'cellLine');
  line(tb.x + tb.w / 2, tb.y + 22, tb.x + tb.w / 2, tb.y + tb.h, 'cellLine');
  text(tb.x + 4, tb.y + 9, options.title ?? 'Vessel', { size: 5, bold: true });
  text(tb.x + 4, tb.y + 17, 'GENERAL ARRANGEMENT', { size: 3.5 });
  const cell = (x: number, y: number, label: string, value: string) => {
    text(x + 2, y + 3.4, label, { size: 2 });
    text(x + 2, y + 9, value, { size: 3.2 });
  };
  cell(tb.x, tb.y + 22, 'SCALE', `1:${scale}`);
  cell(tb.x + tb.w / 2, tb.y + 22, 'SHEET', `${sheet.name}, landscape`);
  cell(tb.x, tb.y + 34, 'UNITS', 'mm');
  cell(tb.x + tb.w / 2, tb.y + 34, 'DATE', options.date ?? new Date().toISOString().slice(0, 10));
  cell(tb.x, tb.y + 45, 'GEOMETRY REVISION', options.revision ?? '—');
  cell(tb.x + tb.w / 2, tb.y + 45, 'DRAWN BY', 'TRESCA, generated');

  const style = [
    // A white halo, so a figure stays legible where it crosses the view's lines.
    'text{font-family:Helvetica,Arial,sans-serif;fill:#000;stroke:#fff;stroke-width:0.9;paint-order:stroke;stroke-linejoin:round}',
    '.frame{fill:none;stroke:#000;stroke-width:0.7}',
    '.visible{fill:none;stroke:#000;stroke-width:0.5;stroke-linejoin:round}',
    '.hidden{fill:none;stroke:#000;stroke-width:0.25;stroke-dasharray:3 1.5}',
    '.centre{stroke:#000;stroke-width:0.18;stroke-dasharray:12 2 2 2}',
    '.thin{fill:none;stroke:#000;stroke-width:0.18}',
    '.dim{stroke:#000;stroke-width:0.18;marker-start:url(#tick);marker-end:url(#tick)}',
    '.dim.both{marker-start:url(#arrow);marker-end:url(#arrow)}',
    '.head{fill:#eee;stroke:#000;stroke-width:0.25}',
    '.cell{fill:none;stroke:#000;stroke-width:0.25}',
    '.cellLine{stroke:#000;stroke-width:0.25}',
  ].join('');
  const defs =
    '<defs>' +
    '<marker id="tick" viewBox="-2 -2 4 4" markerWidth="4" markerHeight="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M-1.4,1.4L1.4,-1.4" stroke="#000" stroke-width="0.35"/></marker>' +
    '<marker id="arrow" viewBox="0 -1.5 4 3" refX="4" markerWidth="3" markerHeight="2.2" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0,-1.1L4,0L0,1.1Z" fill="#000"/></marker>' +
    '</defs>';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">` +
    `<title>${esc(options.title ?? 'Vessel')} — general arrangement</title>` +
    `<style>${style}</style>${defs}<rect width="${W}" height="${H}" fill="#fff"/>` +
    out.join('') +
    '</svg>'
  );
}

/**
 * A part wrapped round the shell, seen from the `towards` side, drawn from its mesh: the exact
 * B-Rep edges the tessellation carries, and the silhouette — every mesh edge between a triangle
 * facing the camera and one facing away. A line is hidden where it lies behind the vessel's axis
 * and within the shell's outline on paper, which is exactly what the shell hides of something
 * wrapped round it. Not general hidden-line removal, and not offered as such.
 */
function fromMesh(
  kernel: GeometryKernel,
  solid: Solid,
  towards: Vec3,
  right: Vec3,
  up: Vec3,
  across: Vec3,
  shellRadius: number,
  tolerance: number
): Projection {
  const mesh = kernel.tessellate(solid, tolerance);
  const point = (array: Float32Array, i: number): Vec3 => [array[3 * i]!, array[3 * i + 1]!, array[3 * i + 2]!];
  const visible: Point2[][] = [];
  const hidden: Point2[][] = [];
  const add = (a: Vec3, b: Vec3) => {
    const middle: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const behind = dot(middle, towards) < 0 && Math.abs(dot(middle, across)) < shellRadius;
    (behind ? hidden : visible).push([
      [dot(a, right), dot(a, up)],
      [dot(b, right), dot(b, up)],
    ]);
  };
  for (let i = 0; i + 1 < mesh.lines.length / 3; i += 2) add(point(mesh.lines, i), point(mesh.lines, i + 1));
  // Vertices are shared within a face but repeated between faces: weld them by position.
  const key = (p: Vec3) => `${Math.round(p[0] / tolerance)},${Math.round(p[1] / tolerance)},${Math.round(p[2] / tolerance)}`;
  const welded = new Map<string, number>();
  const id: number[] = [];
  for (let i = 0; i < mesh.positions.length / 3; i++) {
    const k = key(point(mesh.positions, i));
    if (!welded.has(k)) welded.set(k, welded.size);
    id.push(welded.get(k)!);
  }
  const facing = new Map<string, { sign: number; a: Vec3; b: Vec3 }>();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const corners = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!];
    const [p, q, r] = corners.map((i) => point(mesh.positions, i)) as [Vec3, Vec3, Vec3];
    const normal = cross([q[0] - p[0], q[1] - p[1], q[2] - p[2]], [r[0] - p[0], r[1] - p[1], r[2] - p[2]]);
    const sign = Math.sign(dot(normal, towards));
    for (let e = 0; e < 3; e++) {
      const [i, j] = [corners[e]!, corners[(e + 1) % 3]!];
      const edge = id[i]! < id[j]! ? `${id[i]}-${id[j]}` : `${id[j]}-${id[i]}`;
      const other = facing.get(edge);
      if (!other) facing.set(edge, { sign, a: point(mesh.positions, i), b: point(mesh.positions, j) });
      else {
        if (other.sign * sign < 0) add(other.a, other.b);
        facing.delete(edge);
      }
    }
  }
  return { visible, hidden };
}

/** An opening's mark: the first word of its name where that is a tag (N1, M2, LG3, A1), null otherwise. */
function tagOf(name: string): string | null {
  const first = name.trim().split(/\s+/)[0] ?? '';
  return /^[A-Z]{1,4}\d+[A-Z]?$/i.test(first) ? first : null;
}

/** The angle of a direction round the vessel axis, whole degrees from +X towards +Y, in [0, 360). */
function azimuth(v: Vec3): number {
  const degrees = Math.round((Math.atan2(v[1], v[0]) * 180) / Math.PI);
  return ((degrees % 360) + 360) % 360;
}

/** How far a nozzle stands out from the wall, as its definition states it; its bore when it does not. */
function projectionOf(component: ComponentDefinition): number {
  const d = component.dimensions;
  return d.nozzle_outward_projection ?? (d.nozzle_inside_diameter ?? 50);
}
