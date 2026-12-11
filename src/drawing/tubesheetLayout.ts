// The tubesheet layout: the sheet a shop drills an exchanger's plates from, after the general
// arrangement, the nozzle details, the shell development and the head details.
//
// A tubesheet is the one part of a vessel whose holes are not openings: hundreds or thousands of
// them, on one pitch, to one pattern, out to one circle. So it is not marked out hole by hole, it
// is drilled from its pattern — and the drawing gives exactly that:
//   - a face view, every hole drawn where it is drilled, the outer tube limit, the shell's bore
//     and the pass lanes left undrilled;
//   - a section, for the plate's diameter and thickness;
//   - a detail of the holes at the centre, enlarged, dimensioned with the pitch, the hole and the
//     ligament between two holes.
// A table gives each layout's drilling data. Plates drilled alike are drawn once and called up as
// a pair, since an exchanger's two fixed plates are drilled together so their holes line up.
//
// The holes come from the plate's own pattern, less the tubes the bundle leaves out for its pass
// lanes: the holes to drill are where the tubes go. Where the bundle's tubes and the plate's holes
// do not coincide, the sheet says so rather than drawing either one over the other.
import { toAssembly, toAssemblyVector, type AssemblyModel, type BuiltPart } from '../assembly/buildAssembly.ts';
import { tubePattern } from '../builders/exchangers.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../definition.ts';
import type { GeometryKernel, Point2, Vec3 } from '../kernel/GeometryKernel.ts';
import {
  azimuth,
  cross,
  dot,
  DrawingError,
  drawnParts,
  fmt,
  LEFT_MARGIN,
  MARGIN,
  NOTES,
  Page,
  RIGHT_COLUMN,
  ROW,
  SCALES,
  SHEETS,
  TITLE_BLOCK,
  unit,
  type DrawingOptions,
  type SheetSize,
} from './sheet.ts';

/**
 * A hole drawn smaller than this on paper runs into its neighbours: the sheet steps up a size, or
 * the scale down, until each hole can be counted, up to A0.
 */
const LEGIBLE_HOLE = 3;
/** Paper round each layout: azimuths round the face view, the caption below. */
const ROOM_SIDE = 14;
const ROOM_TOP = 10;
const ROOM_BOTTOM = 24;
/** Paper between the face view and the section under it, and between the face view and the detail. */
const BELOW = 16;
const BETWEEN = 22;
/** The detail's circle on paper, and how many pitches of the pattern it shows across. */
const DETAIL = 64;
const DETAIL_PITCHES = 4.4;
const HATCH = { angle: 45, spacing: 0.8 } as const;
/** Two centres closer than this are the same hole. */
const SAME = 0.05;

/** A pass lane on the face of a plate, in the assembly's frame. */
export interface Lane {
  readonly width: number;
  /** Unit, along the lane. */
  readonly direction: Point2;
  /** A point on the lane's centre line. */
  readonly through: Point2;
}

/** One drilling layout, and every plate drilled to it. */
export interface TubesheetLayout {
  readonly plates: readonly { readonly part: BuiltPart; readonly component: ComponentDefinition }[];
  readonly outside: number;
  readonly thickness: number;
  readonly pitch: number;
  readonly layoutAngle: number;
  readonly pattern: 'triangular' | 'square';
  readonly holeDiameter: number;
  readonly tubeOutsideDiameter: number;
  /** The outermost tube centre's distance from the axis. */
  readonly limitRadius: number;
  readonly shellInsideDiameter?: number;
  /** The centres to drill, in the assembly's frame, across the axis. */
  readonly holes: readonly Point2[];
  /** How many centres the pattern has before the lanes are cleared. */
  readonly patternCount: number;
  readonly lanes: readonly Lane[];
  /** The bundle the lanes were read from, if one was found. */
  readonly bundle?: BuiltPart;
  readonly notes: readonly string[];
}

/** Every tubesheet of the vessel, grouped by the layout it is drilled to. */
export function tubesheetsOf(definition: AssemblyDefinition, model: AssemblyModel): TubesheetLayout[] {
  const drawn = drawnParts(model);
  const byId = new Map(definition.components.map((c) => [c.id, c]));
  const bundles = drawn.filter((p) => p.bundle);
  const layouts = new Map<string, TubesheetLayout & { plates: { part: BuiltPart; component: ComponentDefinition }[] }>();

  for (const part of drawn) {
    const plate = part.idealisations?.find((i) => i.kind === 'equivalent_solid_plate');
    const component = byId.get(part.componentId);
    if (!plate || !component) continue;
    const data = plate.data as Record<string, unknown>;
    const pitch = Number(data.pitch);
    const layoutAngle = Number(data.layoutAngle);
    const limitRadius = Number(data.limitRadius);
    const holeDiameter = Number(data.holeDiameter);
    const tubeOutsideDiameter = Number(data.tubeOutsideDiameter);
    const thickness = Number(data.depth);
    const outside = component.dimensions.flange_outside_diameter ?? NaN;
    if (![pitch, layoutAngle, limitRadius, holeDiameter, tubeOutsideDiameter, thickness, outside].every(Number.isFinite)) continue;
    const notes: string[] = [];

    const flat = (p: Vec3): Point2 => [p[0], p[1]];
    const pattern = tubePattern(pitch, limitRadius, layoutAngle).map((c) => flat(toAssembly([c[0], c[1], 0], part.transform)));

    // The bundle with this pattern: its lanes are what is left undrilled.
    const bundle = bundles.find(
      (b) => Math.abs(b.bundle!.pitch - pitch) < SAME && Math.abs(b.bundle!.layoutAngle - layoutAngle) < 0.5 && Math.abs(b.bundle!.limitRadius - limitRadius) < SAME
    );
    const lanes: Lane[] = [];
    if (bundle?.bundle?.lanes) {
      const { width, azimuths, offsets } = bundle.bundle.lanes;
      azimuths.forEach((a, k) => {
        const rad = (a * Math.PI) / 180;
        const along = toAssemblyVector([Math.cos(rad), Math.sin(rad), 0], bundle.transform);
        const offset = offsets?.[k] ?? 0;
        const on = toAssembly([-offset * Math.sin(rad), offset * Math.cos(rad), 0], bundle.transform);
        const direction = unit([along[0], along[1], 0]);
        lanes.push({ width, direction: [direction[0], direction[1]], through: [on[0], on[1]] });
      });
    }
    const reach = (lane: Lane) => (lane.width + tubeOutsideDiameter) / 2 - 1e-9;
    const across = (c: Point2, lane: Lane) =>
      Math.abs((c[0] - lane.through[0]) * -lane.direction[1] + (c[1] - lane.through[1]) * lane.direction[0]);
    const holes = pattern.filter((c) => lanes.every((lane) => across(c, lane) >= reach(lane)));

    if (bundle) {
      // The holes are drilled where the tubes go: say so where the two disagree.
      const key = (c: Point2) => `${Math.round(c[0] / SAME)},${Math.round(c[1] / SAME)}`;
      const drilled = new Set(holes.map(key));
      const centre = bundle.bundle!;
      const tubes = tubePattern(centre.pitch, centre.limitRadius, centre.layoutAngle).map((c) =>
        flat(toAssembly([c[0], c[1], 0], bundle.transform))
      );
      const kept = tubes.filter((c) => lanes.every((lane) => across(c, lane) >= reach(lane)));
      const missing = kept.filter((c) => !drilled.has(key(c))).length;
      if (missing > 0) notes.push(`${tag(part.name)}: ${missing} of ${bundle.name}'s tubes fall on no hole of this plate — the two patterns do not line up`);
      if (centre.statedCount !== undefined && centre.statedCount !== holes.length) {
        notes.push(`${tag(part.name)}: ${holes.length} holes drilled where ${bundle.name} states ${centre.statedCount} tubes`);
      }
    } else {
      notes.push(`${tag(part.name)}: no tube bundle in the vessel — the plate's whole pattern is drilled, no pass lane known`);
    }

    const shellInsideDiameter = component.dimensions.shell_inside_diameter;
    const layout = {
      outside,
      thickness,
      pitch,
      layoutAngle,
      pattern: (data.pattern === 'square' ? 'square' : 'triangular') as 'triangular' | 'square',
      holeDiameter,
      tubeOutsideDiameter,
      limitRadius,
      ...(shellInsideDiameter !== undefined ? { shellInsideDiameter } : {}),
      holes,
      patternCount: pattern.length,
      lanes,
      ...(bundle ? { bundle } : {}),
      notes,
    };
    // Plates drilled alike share a sheet entry: same plate, same holes in the same places.
    // A plate turned end for end lists the same holes in another order, so they are compared sorted.
    const where = holes.map((c) => `${Math.round(c[0])},${Math.round(c[1])}`).sort();
    const signature = JSON.stringify([outside, thickness, pitch, layoutAngle, holeDiameter, limitRadius, shellInsideDiameter, where]);
    const existing = layouts.get(signature);
    if (existing) {
      existing.plates.push({ part, component });
      (existing.notes as string[]).push(...notes.filter((n) => !existing.notes.includes(n)));
    } else {
      layouts.set(signature, { ...layout, plates: [{ part, component }] });
    }
  }
  return [...layouts.values()];
}

/** Which way the face views look: as the general arrangement's orientation diagram does. */
function viewOf(model: AssemblyModel): { right: Vec3; up: Vec3; looking: string } {
  const saddle = drawnParts(model).find((p) => p.kind === 'saddle_support' && p.mount);
  if (saddle?.mount) {
    // A vessel on saddles is seen from its datum end, its top at the top of the paper.
    const out = toAssemblyVector(saddle.mount.axis, saddle.transform);
    const up = unit([-out[0], -out[1], 0]);
    return { right: cross([0, 0, 1], up), up, looking: 'looking from the datum end' };
  }
  return { right: [1, 0, 0], up: [0, 1, 0], looking: 'looking down' };
}

/**
 * The tubesheet layout sheet. Throws {@link DrawingError} if the vessel has no tubesheet, rather
 * than answering with an empty sheet.
 */
export function tubesheetLayout(
  definition: AssemblyDefinition,
  model: AssemblyModel,
  _kernel: GeometryKernel,
  options: DrawingOptions = {}
): string {
  const layouts = tubesheetsOf(definition, model);
  if (layouts.length === 0) throw new DrawingError('The vessel has no tubesheet: no plate to lay out');
  const view = viewOf(model);

  const cellOf = (layout: TubesheetLayout, scale: number) => ({
    w: layout.outside / scale + BETWEEN + DETAIL + 2 * ROOM_SIDE,
    h: layout.outside / scale + BELOW + layout.thickness / scale + ROOM_TOP + ROOM_BOTTOM,
  });
  const fit = (sheet: SheetSize, scale: number) => {
    const areaW = sheet.width - LEFT_MARGIN - MARGIN - RIGHT_COLUMN;
    const areaH = sheet.height - 2 * MARGIN;
    const shelves: { items: { layout: TubesheetLayout; x: number }[]; height: number; width: number }[] = [];
    for (const layout of layouts) {
      const { w, h } = cellOf(layout, scale);
      if (w > areaW) return null;
      let shelf = shelves[shelves.length - 1];
      if (!shelf || shelf.width + w > areaW) {
        shelf = { items: [], height: 0, width: 0 };
        shelves.push(shelf);
      }
      shelf.items.push({ layout, x: shelf.width });
      shelf.width += w;
      shelf.height = Math.max(shelf.height, h);
    }
    const used = shelves.reduce((s, shelf) => s + shelf.height, 0);
    return used <= areaH ? { shelves, slackH: areaH - used, areaW } : null;
  };
  const smallestHole = Math.min(...layouts.map((l) => l.holeDiameter));
  let chosen: { sheet: SheetSize; scale: number } | null = null;
  // The smallest sheet on which every hole can still be told from its neighbour, else the largest.
  for (const sheet of SHEETS) {
    const scale = SCALES.find((n) => fit(sheet, n) !== null);
    if (scale !== undefined && (smallestHole / scale >= LEGIBLE_HOLE || sheet.name === 'A0')) {
      chosen = { sheet, scale };
      break;
    }
  }
  if (!chosen) throw new DrawingError(`${layouts.length} tubesheet layouts do not fit an A0 sheet at 1:${SCALES[SCALES.length - 1]}`);
  const { sheet, scale } = chosen;
  const { shelves, slackH, areaW } = fit(sheet, scale)!;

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
    for (const { layout, x } of shelf.items) {
      drawLayout(page, patterns, layout, view, scale, offsetX + x + ROOM_SIDE, shelfY + ROOM_TOP, index++);
    }
    shelfY += shelf.height + gap;
  }

  // ---------------------------------------------------------------- drilling data
  const tableX = columnX + 5;
  const tableY = frameY + 8;
  text(tableX, tableY - 1.5, 'DRILLING DATA', { size: 3.2, bold: true });
  const cols = [0, 30, 42, 58, 76, 93, 117, 141] as const;
  const header = ['MARK', 'OFF', 'HOLES', 'HOLE Ø', 'PITCH', 'LAYOUT', 'OTL Ø', 'LIGAMENT'];
  const tw = RIGHT_COLUMN - 10;
  out.push(`<rect x="${tableX}" y="${tableY}" width="${tw}" height="${(layouts.length + 1) * ROW}" class="cell"/>`);
  header.forEach((h, i) => text(tableX + cols[i] + 1.5, tableY + 4.8, h, { size: 2.3, bold: true }));
  layouts.forEach((layout, i) => {
    const y = tableY + (i + 1) * ROW;
    line(tableX, y, tableX + tw, y, 'cellLine');
    const cells = [
      layout.plates.map((p) => tag(p.part.name)).join(', '),
      String(layout.plates.length),
      String(layout.holes.length),
      decimal(layout.holeDiameter),
      decimal(layout.pitch),
      `${fmt(layout.layoutAngle)}° ${layout.pattern === 'triangular' ? 'tri.' : 'sq.'}`,
      decimal(2 * layout.limitRadius + layout.tubeOutsideDiameter),
      decimal(layout.pitch - layout.holeDiameter),
    ];
    cells.forEach((c, k) => text(tableX + cols[k] + 1.5, y + 4.8, c, { size: 2.5 }));
  });

  // ---------------------------------------------------------------- notes and title block
  const titleY = frameY + frameH - TITLE_BLOCK;
  const notesY = titleY - NOTES;
  const generated = [
    `Dimensions in mm. Face views ${view.looking}; 0° along +X, as on the general arrangement. OTL: the outer tube limit, the outermost tube's outside.`,
    'Holes drilled through the plate square to its face. Plates called up together are drilled as a pair, so their holes line up.',
    ...layouts.flatMap((l) =>
      l.patternCount > l.holes.length ? [`${l.plates.map((p) => tag(p.part.name)).join(', ')}: ${l.patternCount - l.holes.length} centres of the pattern left undrilled for the pass lanes`] : []
    ),
    ...layouts.flatMap((l) => l.notes),
    'Generated from the vessel definition: not for construction until checked and approved.',
  ];
  page.notes(columnX + 5, notesY, generated);
  page.titleBlock(columnX, titleY, 'TUBESHEET LAYOUT', `1:${scale}`, sheet, options);
  const style = '.hole{fill:none;stroke:#000;stroke-width:0.18}.otl{fill:none;stroke:#000;stroke-width:0.18;stroke-dasharray:6 1.5 1 1.5}';
  return page.document(sheet, `${options.title ?? 'Vessel'} — tubesheet layout`, style, patterns.join(''));
}

/** One layout: its face view, its section under it, its detail beside it, its caption below. */
function drawLayout(
  page: Page,
  patterns: string[],
  layout: TubesheetLayout,
  view: { right: Vec3; up: Vec3 },
  scale: number,
  left: number,
  top: number,
  index: number
): void {
  const { out, line, text } = page;
  const D = layout.outside;
  const R = D / 2 / scale;
  const cx = left + R;
  const cy = top + R;
  const onPaper = (c: Point2): Point2 => {
    const p: Vec3 = [c[0], c[1], 0];
    return [cx + dot(p, view.right) / scale, cy - dot(p, view.up) / scale];
  };
  const circle = (x: number, y: number, r: number, cls: string) =>
    out.push(`<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${r.toFixed(2)}" class="${cls}"/>`);

  // ---------------------------------------------------------------- face view
  circle(cx, cy, R, 'visible');
  if (layout.shellInsideDiameter !== undefined) circle(cx, cy, layout.shellInsideDiameter / 2 / scale, 'hidden');
  const otl = 2 * layout.limitRadius + layout.tubeOutsideDiameter;
  circle(cx, cy, otl / 2 / scale, 'otl');
  for (const h of layout.holes) {
    const [x, y] = onPaper(h);
    circle(x, y, layout.holeDiameter / 2 / scale, 'hole');
  }
  // The crosshair, each arm named with the azimuth it points at.
  const arm = R + 4;
  line(cx - arm, cy, cx + arm, cy, 'centre');
  line(cx, cy - arm, cx, cy + arm, 'centre');
  const negate = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
  text(cx + arm + 1, cy + 1.2, `${azimuth(view.right)}°`, { size: 2.6 });
  text(cx, cy - arm - 1.5, `${azimuth(view.up)}°`, { size: 2.6, anchor: 'middle' });
  text(cx - arm - 1, cy + 1.2, `${azimuth(negate(view.right))}°`, { size: 2.6, anchor: 'end' });
  text(cx, cy + arm + 4, `${azimuth(negate(view.up))}°`, { size: 2.6, anchor: 'middle' });
  // The pass lanes, as centre lines across the outer tube limit.
  for (const lane of layout.lanes) {
    const half = otl / 2;
    const a = onPaper([lane.through[0] - half * lane.direction[0], lane.through[1] - half * lane.direction[1]]);
    const b = onPaper([lane.through[0] + half * lane.direction[0], lane.through[1] + half * lane.direction[1]]);
    line(a[0], a[1], b[0], b[1], 'centre');
    text(b[0] + 1, b[1] - 1, `PASS LANE ${decimal(lane.width)}`, { size: 2.2 });
  }
  // The outer tube limit, called out on a leader at 45°.
  const lead = (otl / 2 / scale) * Math.SQRT1_2;
  line(cx + lead, cy - lead, cx + R + 2, cy - R - 2, 'thin');
  text(cx + R + 2.5, cy - R - 2.5, `OTL Ø${decimal(otl)}`, { size: 2.4 });
  // Where the detail is taken: where the pattern is whole round a hole — no lane or limit cutting
  // into it — and, of those, nearest the axis.
  const detailReach = (DETAIL_PITCHES * layout.pitch) / 2;
  const around = (c: Point2) => layout.holes.filter((h) => Math.hypot(h[0] - c[0], h[1] - c[1]) <= detailReach - layout.holeDiameter / 2).length;
  const counts = layout.holes.map(around);
  const fullest = Math.max(0, ...counts);
  const middle = layout.holes
    .filter((_, i) => counts[i] === fullest)
    .reduce<Point2>((best, h) => (Math.hypot(h[0], h[1]) < Math.hypot(best[0], best[1]) ? h : best), layout.holes[counts.indexOf(fullest)] ?? [0, 0]);
  const [mx, my] = onPaper(middle);
  circle(mx, my, Math.max(detailReach / scale, 2), 'thin');
  text(mx + detailReach / scale + 0.8, my + detailReach / scale + 2.6, 'A', { size: 2.8, bold: true });

  // ---------------------------------------------------------------- section, under the face view
  const t = layout.thickness / scale;
  const sy = cy + R + BELOW;
  const id = `ts${index}`;
  patterns.push(
    `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${HATCH.spacing}" height="${HATCH.spacing}" patternTransform="rotate(${HATCH.angle})">` +
      `<line x1="0" y1="0" x2="0" y2="${HATCH.spacing}" stroke="#000" stroke-width="0.15"/></pattern>`
  );
  out.push(`<rect x="${(cx - R).toFixed(2)}" y="${sy.toFixed(2)}" width="${(2 * R).toFixed(2)}" height="${t.toFixed(2)}" class="visible" style="fill:${t < 2 ? '#000' : `url(#${id})`}"/>`);
  line(cx, sy - 3, cx, sy + t + 3, 'centre');
  // The outside diameter above the section, the thickness to its right.
  const dimY = sy - 4;
  out.push(`<line x1="${(cx - R).toFixed(2)}" y1="${dimY.toFixed(2)}" x2="${(cx + R).toFixed(2)}" y2="${dimY.toFixed(2)}" class="dim both"/>`);
  text(cx - R / 2, dimY - 1.2, `Ø${decimal(D)}`, { anchor: 'middle', size: 2.6 });
  const tx = cx + R + 5;
  line(cx + R + 0.5, sy, tx + 1, sy, 'thin');
  line(cx + R + 0.5, sy + t, tx + 1, sy + t, 'thin');
  text(tx + 2, sy + t / 2 + 1, `${decimal(layout.thickness)} thk`, { size: 2.6 });

  // ---------------------------------------------------------------- detail A, beside the face view
  const detailScale = SCALES.find((n) => (DETAIL_PITCHES * layout.pitch) / n <= DETAIL) ?? SCALES[SCALES.length - 1];
  const dcx = cx + R + BETWEEN + DETAIL / 2;
  const dcy = top + DETAIL / 2;
  const dR = DETAIL / 2;
  circle(dcx, dcy, dR, 'thin');
  const toDetail = (c: Point2): Point2 => {
    const p: Vec3 = [c[0] - middle[0], c[1] - middle[1], 0];
    return [dcx + dot(p, view.right) / detailScale, dcy - dot(p, view.up) / detailScale];
  };
  const near = layout.holes.filter((h) => Math.hypot(h[0] - middle[0], h[1] - middle[1]) <= detailReach - layout.holeDiameter / 2);
  for (const h of near) {
    const [x, y] = toDetail(h);
    circle(x, y, layout.holeDiameter / 2 / detailScale, 'visible');
    line(x - 1.2, y, x + 1.2, y, 'thin');
    line(x, y - 1.2, x, y + 1.2, 'thin');
  }
  // The pitch, between the centre hole and its nearest neighbour, and the ligament between them.
  const neighbour = near
    .filter((h) => h !== middle)
    .reduce<Point2 | null>((best, h) => {
      const d = Math.hypot(h[0] - middle[0], h[1] - middle[1]);
      return best === null || d < Math.hypot(best[0] - middle[0], best[1] - middle[1]) - SAME ? h : best;
    }, null);
  if (neighbour) {
    const [ax, ay] = toDetail(middle);
    const [bx, by] = toDetail(neighbour);
    const len = Math.hypot(bx - ax, by - ay);
    // The pitch is dimensioned on the outermost pair of neighbours in the detail, its dimension line
    // outside them: inside a pattern every side of a hole leads to another hole.
    const pairs = near.flatMap((p, i) =>
      near.slice(i + 1).filter((q) => Math.abs(Math.hypot(q[0] - p[0], q[1] - p[1]) - layout.pitch) < SAME).map((q) => [toDetail(p), toDetail(q)] as const)
    );
    const outermost = pairs.reduce<(typeof pairs)[number] | null>((best, pair) => {
      const reach = (s: (typeof pairs)[number]) => Math.hypot((s[0][0] + s[1][0]) / 2 - dcx, (s[0][1] + s[1][1]) / 2 - dcy);
      return best === null || reach(pair) > reach(best) + 0.01 ? pair : best;
    }, null);
    if (outermost) {
      const [[px, py], [qx, qy]] = outermost;
      const span = Math.hypot(qx - px, qy - py);
      let [nx, ny] = [-(qy - py) / span, (qx - px) / span];
      // Outwards, away from the detail's centre.
      if (nx * ((px + qx) / 2 - dcx) + ny * ((py + qy) / 2 - dcy) < 0) [nx, ny] = [-nx, -ny];
      const off = layout.holeDiameter / 2 / detailScale + 2.5;
      line(px + nx * 1, py + ny * 1, px + nx * (off + 1), py + ny * (off + 1), 'thin');
      line(qx + nx * 1, qy + ny * 1, qx + nx * (off + 1), qy + ny * (off + 1), 'thin');
      out.push(
        `<line x1="${(px + nx * off).toFixed(2)}" y1="${(py + ny * off).toFixed(2)}" x2="${(qx + nx * off).toFixed(2)}" y2="${(qy + ny * off).toFixed(2)}" class="dim both"/>`
      );
      text((px + qx) / 2 + nx * (off + 2.2), (py + qy) / 2 + ny * (off + 2.2) + 1, `p ${decimal(layout.pitch)}`, { anchor: 'middle', size: 2.6 });
    }
    // The ligament itself, drawn bold between the centre hole and its neighbour; its width is in
    // the caption, for the same reason.
    const r = layout.holeDiameter / 2 / detailScale;
    const [ex, ey] = [ax + ((bx - ax) / len) * r, ay + ((by - ay) / len) * r];
    const [fx, fy] = [bx - ((bx - ax) / len) * r, by - ((by - ay) / len) * r];
    line(ex, ey, fx, fy, 'visible');
  }
  text(dcx, dcy + dR + 5, `DETAIL A  1:${detailScale}`, { anchor: 'middle', size: 2.8, bold: true });
  text(dcx, dcy + dR + 9.5, `Ø${decimal(layout.holeDiameter)} holes, ${fmt(layout.layoutAngle)}° ${layout.pattern}`, { anchor: 'middle', size: 2.4 });
  text(dcx, dcy + dR + 13.5, `ligament ${decimal(layout.pitch - layout.holeDiameter)} between holes`, { anchor: 'middle', size: 2.4 });

  // ---------------------------------------------------------------- caption
  const marks = layout.plates.map((p) => tag(p.part.name));
  const captionY = sy + t + 12;
  text(cx, captionY, `${marks.join(', ')} — ${layout.plates.length > 1 ? `${layout.plates.length} off, drilled as a pair` : describe(layout.plates[0]!.part)}`, {
    anchor: 'middle',
    size: 3.2,
    bold: true,
  });
  text(cx, captionY + 4.5, `${layout.holes.length} holes Ø${decimal(layout.holeDiameter)} on ${decimal(layout.pitch)} pitch  1:${scale}`, {
    anchor: 'middle',
    size: 2.6,
  });
}

const tag = (name: string) => name.trim().split(/\s+/)[0] ?? name;
const describe = (part: BuiltPart) => part.name.replace(/^\S+\s*/, '') || part.kind.replace(/_/g, ' ');
/** A drilling figure to the tenth of a millimetre where it has one: 19.05 is not 19. */
const decimal = (value: number) => (Math.abs(value - Math.round(value)) < 0.005 ? String(Math.round(value)) : value.toFixed(2).replace(/0$/, ''));
