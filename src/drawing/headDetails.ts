// The head details: the fourth sheet of a vessel's drawing set, after the general arrangement, the
// nozzle details and the shell development.
//
// A formed head is not rolled in the shop, it is ordered from a head maker. So it has no
// development; what it needs instead is the data a head is ordered by, plus where its holes are to
// be cut once it arrives. Each formed head is given two views:
//   - a section through its axis, pole up, hatched. It is dimensioned with what an order states: the
//     inside diameter, the wall, the inside depth from the tangent line, the straight flange, and
//     the crown and knuckle radii or the ellipse ratio.
//   - a plan, seen from outside along the axis. Every hole is drawn as the line where its bore meets
//     the head's mean surface, projected onto the plan. That line is what is marked on the head, and
//     it is not a circle unless the hole runs along the vessel axis.
// A marking-out table then gives each hole by azimuth and radius from the axis, its height above the
// tangent line, and the angle its axis makes with the vessel's.
//
// Every figure is read from the built model: the profile from the head's own mean-surface meridian,
// the holes from the openings the builder cut. This is a drawing of a vessel, not general CAD (the
// user's ruling, 2026-12-05).
import { toAssembly, type AssemblyModel, type BuiltPart } from '../assembly/buildAssembly.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../definition.ts';
import type { GeometryKernel, Point2, Vec3 } from '../kernel/GeometryKernel.ts';
import { holeOnSurface } from './holes.ts';
import {
  dot,
  DrawingError,
  drawnParts,
  fmt,
  LEFT_MARGIN,
  MARGIN,
  notesHeight,
  openingsOf,
  Page,
  RIGHT_COLUMN,
  ROW,
  SCALES,
  SHEETS,
  TITLE_BLOCK,
  type DrawingOptions,
  type Placed,
  type SheetSize,
} from './sheet.ts';

/** The heads a head maker forms. A flat head is cut from plate and has no profile to order. */
const FORMED = new Set(['ellipsoidal_head', 'torispherical_head', 'hemispherical_head']);
/** Drawn no coarser than this where any sheet allows it. */
const PREFERRED_SCALE = 20;
/** Paper round each view: dimensions on the left and right, azimuths round the plan, the caption below. */
const ROOM_SIDE = 16;
const ROOM_TOP = 10;
const ROOM_BOTTOM = 22;
/** Paper between a head's section and its plan: the section's depth dimension and the plan's azimuth labels. */
const BETWEEN = 26;
const HATCH = { angle: 45, spacing: 0.8 } as const;

/** A formed head, read from the built model. */
export interface Head {
  readonly part: BuiltPart;
  readonly component: ComponentDefinition;
  /** Its mean-surface meridian in its own frame, pole up: [radius, height above its lower junction]. */
  readonly meridian: readonly Point2[];
  readonly thickness: number;
  /** Where its straight flange ends and its curve begins, above its lower junction. */
  readonly tangentLine: number;
  /** +1 where its pole points up the vessel axis, −1 where it points down. */
  readonly facing: 1 | -1;
  readonly holes: readonly HeadHole[];
  readonly notes: readonly string[];
}

/** An opening in a head, where it meets the mean surface. */
export interface HeadHole {
  readonly placed: Placed;
  readonly mark: string;
  /** The assembly's azimuth of its centre, whole degrees; null at the pole. */
  readonly azimuth: number | null;
  /** Its centre's distance from the vessel axis. */
  readonly radius: number;
  /** Its centre's height above the tangent line, along the axis. */
  readonly height: number;
  /** The angle between its axis and the vessel's, in degrees. */
  readonly angle: number;
  /** Its outline on the plan, seen from outside: right and up on the paper. */
  readonly plan: readonly Point2[];
  readonly centre: Point2;
}

/** Every formed head of the vessel's run, top first, with its holes on its mean surface. */
export function headsOf(definition: AssemblyDefinition, model: AssemblyModel): { heads: Head[]; skipped: string[] } {
  const drawn = drawnParts(model);
  const { placed, markOf } = openingsOf(definition, drawn);
  const byId = new Map(definition.components.map((c) => [c.id, c]));
  const heads: (Head & { top: number })[] = [];
  const skipped: string[] = [];
  for (const part of drawn) {
    if (!FORMED.has(part.kind) || !part.meridian || part.meridian.length < 3) continue;
    const component = byId.get(part.componentId);
    if (!component) continue;
    if (part.transform.turn) {
      skipped.push(`${part.name}: after a pipe bend, off the vessel's axis — not detailed`);
      continue;
    }
    const thickness = component.dimensions.thickness ?? 0;
    const meridian = part.meridian;
    const tangentLine = part.tangentLine ?? meridian[0]![1];
    // The meridian in the assembly's frame, as radius at each height, for tracing the holes.
    const along = meridian.map((q) => [q[0], toAssembly([q[0], 0, q[1]], part.transform)[2]] as Point2);
    const poleZ = along[along.length - 1]![1];
    const baseZ = along[0]![1];
    const facing: 1 | -1 = poleZ > baseZ ? 1 : -1;
    const sorted = [...along].sort((p, q) => p[1] - q[1]);
    const surface = (z: number) => {
      // Past the pole there is no head, so even a point on the axis is outside it. Past the
      // junction, the flange's radius carries on.
      if (facing * (z - poleZ) >= 0) return -1;
      if (facing * (z - baseZ) < 0) return along[0]![0];
      for (let i = 0; i + 1 < sorted.length; i++) {
        const [r0, z0] = sorted[i]!;
        const [r1, z1] = sorted[i + 1]!;
        if (z >= z0 && z <= z1) return z1 === z0 ? Math.max(r0, r1) : r0 + ((r1 - r0) * (z - z0)) / (z1 - z0);
      }
      return 0;
    };
    const notes: string[] = [];
    const holes: HeadHole[] = [];
    for (const p of placed.filter((q) => q.host.componentId === part.componentId)) {
      const mark = markOf(p.component.name);
      const traced = holeOnSurface(p, surface, thickness);
      if (!traced) {
        notes.push(`${mark}: its hole does not meet ${part.name}'s mean surface all round — not detailed`);
        continue;
      }
      const toPlan = (q: Vec3): Point2 => [facing * q[0], q[1]];
      const { centre } = traced;
      const radius = Math.hypot(centre[0], centre[1]);
      const tangentZ = toAssembly([0, 0, tangentLine], part.transform)[2];
      holes.push({
        placed: p,
        mark,
        azimuth: radius < 0.5 ? null : ((Math.round((Math.atan2(centre[1], centre[0]) * 180) / Math.PI) % 360) + 360) % 360,
        radius,
        height: facing * (centre[2] - tangentZ),
        angle: (Math.acos(Math.min(1, Math.abs(dot(p.axis, [0, 0, 1])))) * 180) / Math.PI,
        plan: traced.outline.map(toPlan),
        centre: toPlan(centre),
      });
    }
    heads.push({ part, component, meridian, thickness, tangentLine, facing, holes, notes, top: Math.max(poleZ, baseZ) });
  }
  heads.sort((p, q) => q.top - p.top);
  return { heads, skipped };
}

/**
 * The sheet of head details. Throws {@link DrawingError} if the vessel has no formed head, rather
 * than answering with an empty sheet.
 */
export function headDetails(
  definition: AssemblyDefinition,
  model: AssemblyModel,
  _kernel: GeometryKernel,
  options: DrawingOptions = {}
): string {
  const { heads, skipped } = headsOf(definition, model);
  if (heads.length === 0) throw new DrawingError('The vessel has no formed head: no head to detail');

  // A head's cell holds its section and its plan side by side, both as wide as its outside diameter.
  const sizeOf = (head: Head) => {
    const outside = 2 * (head.meridian[0]![0] + head.thickness / 2);
    const tall = head.meridian[head.meridian.length - 1]![1] + head.thickness / 2;
    return { outside, tall };
  };
  const layout = (sheet: SheetSize, scale: number) => {
    const areaW = sheet.width - LEFT_MARGIN - MARGIN - RIGHT_COLUMN;
    const areaH = sheet.height - 2 * MARGIN;
    const shelves: { items: { head: Head; x: number; w: number }[]; height: number; width: number }[] = [];
    for (const head of heads) {
      const { outside, tall } = sizeOf(head);
      const w = (2 * outside) / scale + BETWEEN + 2 * ROOM_SIDE;
      const h = Math.max(tall, outside) / scale + ROOM_TOP + ROOM_BOTTOM;
      if (w > areaW) return null;
      let shelf = shelves[shelves.length - 1];
      if (!shelf || shelf.width + w > areaW) {
        shelf = { items: [], height: 0, width: 0 };
        shelves.push(shelf);
      }
      shelf.items.push({ head, x: shelf.width, w });
      shelf.width += w;
      shelf.height = Math.max(shelf.height, h);
    }
    const used = shelves.reduce((s, shelf) => s + shelf.height, 0);
    return used <= areaH ? { shelves, slackH: areaH - used, areaW } : null;
  };
  let chosen: { sheet: SheetSize; scale: number } | null = null;
  for (const sheet of SHEETS) {
    const scale = SCALES.find((n) => layout(sheet, n) !== null);
    if (scale !== undefined && (scale <= PREFERRED_SCALE || sheet.name === 'A0')) {
      chosen = { sheet, scale };
      break;
    }
  }
  if (!chosen) throw new DrawingError(`${heads.length} heads do not fit an A0 sheet at 1:${SCALES[SCALES.length - 1]}`);
  const { sheet, scale } = chosen;
  const { shelves, slackH, areaW } = layout(sheet, scale)!;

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
  const gap = slackH / (shelves.length + 1);
  let shelfY = frameY + gap;
  let index = 0;
  for (const shelf of shelves) {
    const offsetX = frameX + (areaW - shelf.width) / 2;
    for (const { head, x } of shelf.items) {
      drawHead(page, patterns, head, scale, offsetX + x + ROOM_SIDE, shelfY + ROOM_TOP, shelf.height - ROOM_TOP - ROOM_BOTTOM, index++);
    }
    shelfY += shelf.height + gap;
  }

  // ---------------------------------------------------------------- marking-out table
  const rows = heads.flatMap((head) => head.holes.map((hole) => ({ head, hole })));
  const tableX = columnX + 5;
  const tableY = frameY + 8;
  const titleY = frameY + frameH - TITLE_BLOCK;
  // The notes are measured first: the box takes its height from them and the table stops above it.
  const generated = [
    'Dimensions in mm. Section through the axis, pole up; plan seen from outside along the axis.',
    'Holes are where the bore meets the mean surface, projected on the plan. RADIUS from the vessel axis, HEIGHT above the tangent line, AXIS the angle to the vessel axis.',
    'Generated from the vessel definition: not for construction until checked and approved.',
    ...heads.flatMap((h) => h.notes),
    ...skipped,
  ];
  const notesY = titleY - notesHeight(generated);
  const fit = Math.max(0, Math.floor((notesY - tableY - 12) / ROW));
  if (rows.length > 0) {
    text(tableX, tableY - 1.5, 'MARKING OUT', { size: 3.2, bold: true });
    const cols = [0, 16, 38, 62, 88, 114, 146] as const;
    const header = ['MARK', 'HEAD', 'AZIMUTH', 'RADIUS', 'HEIGHT', 'AXIS', 'CUT Ø'];
    const tw = RIGHT_COLUMN - 10;
    out.push(`<rect x="${tableX}" y="${tableY}" width="${tw}" height="${(Math.min(rows.length, fit) + 1) * ROW}" class="cell"/>`);
    header.forEach((h, i) => text(tableX + cols[i] + 1.5, tableY + 4.8, h, { size: 2.4, bold: true }));
    rows.slice(0, fit).forEach(({ head, hole }, i) => {
      const y = tableY + (i + 1) * ROW;
      line(tableX, y, tableX + tw, y, 'cellLine');
      const cells = [
        hole.mark,
        tagOrName(head.part.name),
        hole.azimuth === null ? 'on axis' : `${hole.azimuth}°`,
        fmt(hole.radius),
        fmt(hole.height),
        hole.angle < 0.05 ? '∥ vessel' : `${hole.angle.toFixed(1)}°`,
        fmt(2 * hole.placed.opening.radius),
      ];
      cells.forEach((c, k) => text(tableX + cols[k] + 1.5, y + 4.8, c, { size: 2.5 }));
    });
    if (rows.length > fit) text(tableX, tableY + (fit + 1) * ROW + 4, `… and ${rows.length - fit} more`, { size: 2.4 });
  }

  // ---------------------------------------------------------------- notes and title block
  page.notes(columnX + 5, notesY, generated);
  page.titleBlock(columnX, titleY, 'HEAD DETAILS', `1:${scale}`, sheet, options);
  return page.document(sheet, `${options.title ?? 'Vessel'} — head details`, '', patterns.join(''));
}

/** One head: its section on the left, its plan on the right, its caption below both. */
function drawHead(page: Page, patterns: string[], head: Head, scale: number, left: number, top: number, roomH: number, index: number): void {
  const { out, line, text } = page;
  const t = head.thickness;
  const mid = head.meridian;
  const rMid = mid[0]![0];
  const outside = 2 * (rMid + t / 2);
  const inside = 2 * (rMid - t / 2);
  const poleMid = mid[mid.length - 1]![1];
  const tall = poleMid + t / 2;
  // Both views are centred on the shelf's middle height; the caption goes under the taller of the two.
  const viewH = Math.max(tall, outside) / scale;
  const middle = top + roomH / 2;
  const baseY = middle + tall / scale / 2;

  // ---------------------------------------------------------------- section, pole up
  const cx = left + outside / 2 / scale;
  const X = (r: number) => cx + r / scale;
  const Y = (z: number) => baseY - z / scale;
  // The mean meridian offset half the wall either way, along its normal: out to the outside surface,
  // in to the inside one. The normal points away from the vessel's inside.
  const normals = mid.map((_, i) => {
    const a = mid[Math.max(0, i - 1)]!;
    const b = mid[Math.min(mid.length - 1, i + 1)]!;
    const [dr, dz] = [b[0] - a[0], b[1] - a[1]];
    const n = Math.hypot(dr, dz) || 1;
    return [dz / n, -dr / n] as const;
  });
  const offset = (k: number) => mid.map((q, i) => [q[0] + k * normals[i]![0], q[1] + k * normals[i]![1]] as Point2);
  const outer = offset(t / 2);
  const inner = offset(-t / 2);
  const id = `hh${index}`;
  patterns.push(
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${HATCH.spacing}" height="${HATCH.spacing}" patternTransform="rotate(${HATCH.angle})">` +
      `<line x1="0" y1="0" x2="0" y2="${HATCH.spacing}" stroke="#000" stroke-width="0.15"/></pattern>`
  );
  // A wall too thin on paper to carry a hatch is filled solid, as a thin section is drawn.
  const fill = t / scale < 2 ? '#000' : `url(#${id})`;
  for (const side of [1, -1]) {
    const wall = [...outer, ...[...inner].reverse()].map((q) => `${X(side * q[0]).toFixed(2)},${Y(q[1]).toFixed(2)}`);
    // Inline, since the class's own fill:none would win over a fill attribute.
    out.push(`<path d="M${wall.join('L')}Z" class="visible" style="fill:${fill}"/>`);
  }
  // The tangent line, and the axis.
  line(X(-outside / 2) - 2, Y(head.tangentLine), X(outside / 2) + 2, Y(head.tangentLine), 'thin');
  line(cx, Y(0) + 3, cx, Y(tall) - 3, 'centre');

  // The inside diameter, below the flange.
  const dimY = Y(0) + 6;
  line(X(-inside / 2), Y(0) + 1, X(-inside / 2), dimY + 1, 'thin');
  line(X(inside / 2), Y(0) + 1, X(inside / 2), dimY + 1, 'thin');
  out.push(`<line x1="${X(-inside / 2).toFixed(2)}" y1="${dimY.toFixed(2)}" x2="${X(inside / 2).toFixed(2)}" y2="${dimY.toFixed(2)}" class="dim both"/>`);
  text(cx, dimY - 1.2, `Ø${fmt(inside)} ID`, { anchor: 'middle', size: 2.8 });
  // The inside depth, from the tangent line to the inside of the pole, on the right.
  const depth = poleMid - t / 2 - head.tangentLine;
  const right = X(outside / 2) + 7;
  line(cx + 1, Y(poleMid - t / 2), right + 1, Y(poleMid - t / 2), 'thin');
  out.push(`<line x1="${right.toFixed(2)}" y1="${Y(head.tangentLine).toFixed(2)}" x2="${right.toFixed(2)}" y2="${Y(poleMid - t / 2).toFixed(2)}" class="dim both"/>`);
  text(right - 1.2, (Y(head.tangentLine) + Y(poleMid - t / 2)) / 2, fmt(depth), { anchor: 'middle', size: 2.8, rotate: true });
  // The straight flange, on the left.
  if (head.tangentLine > 0.5) {
    const leftX = X(-outside / 2) - 6;
    out.push(`<line x1="${leftX.toFixed(2)}" y1="${Y(0).toFixed(2)}" x2="${leftX.toFixed(2)}" y2="${Y(head.tangentLine).toFixed(2)}" class="dim both"/>`);
    text(leftX - 1.2, (Y(0) + Y(head.tangentLine)) / 2, `SF ${fmt(head.tangentLine)}`, { anchor: 'middle', size: 2.4, rotate: true });
  }

  // ---------------------------------------------------------------- plan, from outside
  const pcx = left + outside / scale + BETWEEN + outside / 2 / scale;
  const pcy = middle;
  const U = (u: number) => pcx + u / scale;
  const V = (v: number) => pcy - v / scale;
  out.push(`<circle cx="${pcx.toFixed(2)}" cy="${pcy.toFixed(2)}" r="${(outside / 2 / scale).toFixed(2)}" class="visible"/>`);
  if (head.part.kind === 'torispherical_head' && head.component.dimensions.knuckle_radius !== undefined) {
    // Where the knuckle gives way to the crown: the mean meridian's sharpest change of curvature.
    const joint = knuckleJoint(mid);
    if (joint !== null) out.push(`<circle cx="${pcx.toFixed(2)}" cy="${pcy.toFixed(2)}" r="${(joint / scale).toFixed(2)}" class="hidden"/>`);
  }
  // The assembly's azimuths: 0° along +X, 90° along +Y, as seen from this side.
  const reach = outside / 2 / scale + 3;
  for (const a of [0, 90, 180, 270]) {
    const rad = (a * Math.PI) / 180;
    const [u, v] = [head.facing * Math.cos(rad), Math.sin(rad)];
    line(pcx - u * reach, pcy + v * reach, pcx + u * reach, pcy - v * reach, 'centre');
    text(pcx + u * (reach + 3), pcy - v * (reach + 3) + 1, `${a}°`, { anchor: 'middle', size: 2.4 });
  }
  for (const hole of head.holes) {
    out.push(`<path d="M${hole.plan.map((q) => `${U(q[0]).toFixed(2)},${V(q[1]).toFixed(2)}`).join('L')}Z" class="visible"/>`);
    const [u, v] = [U(hole.centre[0]), V(hole.centre[1])];
    line(u - 2, v, u + 2, v, 'thin');
    line(u, v - 2, u, v + 2, 'thin');
    const size = (hole.placed.opening.radius / scale) * 0.7 + 1;
    text(u + size, v - size, hole.mark, { size: 2.8, bold: true });
  }

  // ---------------------------------------------------------------- caption
  const what = profileOf(head, inside);
  const captionX = (left + pcx + outside / 2 / scale) / 2;
  const captionY = middle + viewH / 2 + 12;
  text(captionX, captionY, `${tagOrName(head.part.name)} — ${head.part.name.replace(/^\S+\s*/, '') || head.part.kind.replace(/_/g, ' ')}`, {
    anchor: 'middle',
    size: 3.2,
    bold: true,
  });
  text(captionX, captionY + 4.5, `${what}, Ø${fmt(outside)} OD × ${String(t)}  1:${scale}`, { anchor: 'middle', size: 2.6 });
}

/** What a head maker orders the profile by. */
function profileOf(head: Head, inside: number): string {
  const d = head.component.dimensions;
  switch (head.part.kind) {
    case 'torispherical_head':
      return `Torispherical, crown R ${fmt(d.crown_radius ?? NaN)}, knuckle r ${fmt(d.knuckle_radius ?? NaN)}`;
    case 'ellipsoidal_head': {
      const depth = head.meridian[head.meridian.length - 1]![1] - head.thickness / 2 - head.tangentLine;
      const ratio = inside / (2 * depth);
      return `Ellipsoidal ${Math.abs(ratio - Math.round(ratio)) < 0.02 ? String(Math.round(ratio)) : ratio.toFixed(2)}:1`;
    }
    default:
      return `Hemispherical, R ${fmt(inside / 2)} inside`;
  }
}

/** The mean radius at which a torisphere's knuckle meets its crown: where the meridian's turning rate falls most. */
function knuckleJoint(meridian: readonly Point2[]): number | null {
  const turn = (i: number) => {
    const a = meridian[i - 1]!;
    const b = meridian[i]!;
    const c = meridian[i + 1]!;
    const t1 = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const t2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
    const len = (Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1])) / 2;
    return Math.abs(t2 - t1) / (len || 1);
  };
  let best: { at: number; drop: number } | null = null;
  for (let i = 2; i + 2 < meridian.length; i++) {
    const drop = turn(i) - turn(i + 1);
    if (best === null || drop > best.drop) best = { at: meridian[i]![0], drop };
  }
  return best && best.drop > 0 ? best.at : null;
}

const tagOrName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
