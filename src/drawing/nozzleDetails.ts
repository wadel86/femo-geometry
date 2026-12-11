// The nozzle details: the second sheet of a vessel's drawing set, after the general arrangement.
//
// One detail per opening, a section through its axis: what a fabricator needs to set a nozzle in,
// and what the general arrangement is too small to show — the neck's bore and wall, the pad, the
// host's wall where it is pierced, and how far the neck stands out from it. The cut is taken in
// the plane holding the opening's axis and the vessel's, so a nozzle on a course is seen square to
// the shell and the shell runs across the detail as a straight band; the half of the metal on the
// near side of the plane is taken away, the faces it leaves are hatched, and what is seen beyond
// them is drawn by exact hidden-line removal. Every figure is read from the built model: the bore,
// the wall and the pad from the neck the builder made, the projection measured on the section.
//
// A drawing of a vessel, not general CAD (the user, 2026-12-05): no editable views, regenerated
// whole whenever the definition changes.
import { solidToAssembly, type AssemblyModel, type BuiltPart } from '../assembly/buildAssembly.ts';
import type { AssemblyDefinition } from '../definition.ts';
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
  openingsOf,
  Page,
  RIGHT_COLUMN,
  SCALES,
  SHEETS,
  TITLE_BLOCK,
  unit,
  type DrawingOptions,
  type Placed,
  type SheetSize,
} from './sheet.ts';

/** Details are drawn no coarser than this where any sheet allows it; a coarser one is a larger sheet's. */
const PREFERRED_SCALE = 5;
/** A solid repeated more often than this is a bundle's tubes: left out, as the general arrangement leaves it. */
const MAX_REPEATS_DRAWN = 20;
/** Parts swept along a helix: a boolean on them costs minutes, and a nozzle never passes through one. */
const SWEPT = new Set(['half_pipe_jacket']);
/** Paper round each detail's view, for its dimensions on the right and above, and its title below. */
const ROOM_SIDE = 34;
const ROOM_TOP = 22;
const ROOM_BOTTOM = 16;
/** Hatch spacing on paper, mm; each part of a detail is hatched another way. */
const HATCHES = [
  { angle: 45, spacing: 0.8 },
  { angle: -45, spacing: 0.8 },
  { angle: 45, spacing: 0.5 },
  { angle: -45, spacing: 0.5 },
] as const;

/** One opening's section, in model mm on its own paper axes: u across the neck, v out along it. */
interface Detail {
  readonly placed: Placed;
  readonly visible: readonly (readonly Point2[])[];
  /** Each part's cut faces as triangles, the host's first, then the neck's. */
  readonly hatched: readonly { readonly part: BuiltPart; readonly triangles: readonly (readonly [Point2, Point2, Point2])[] }[];
  /** The opening's centre, where its axis meets the host's outside surface. */
  readonly centre: Point2;
  /** The neck's outer end, along v. */
  readonly face: number;
  /** The host's outside surface beside the neck, along v; null where the section found none. */
  readonly hostOutside: number | null;
  readonly box: { readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number };
  readonly notes: readonly string[];
}

/**
 * The sheet of details. Throws {@link DrawingError} where there is nothing to draw — no opening,
 * or a kernel without hidden-line removal — rather than answering with an empty sheet.
 */
export function nozzleDetails(
  definition: AssemblyDefinition,
  model: AssemblyModel,
  kernel: GeometryKernel,
  options: DrawingOptions = {}
): string {
  if (!kernel.project) throw new DrawingError('This kernel has no hidden-line removal: no view can be drawn');
  const drawn = drawnParts(model);
  const { placed, markOf, serviceOf } = openingsOf(definition, drawn);
  const withNeck = placed.filter((p) => p.part.neck !== undefined);
  if (withNeck.length === 0) throw new DrawingError('The vessel has no nozzle with a neck: no detail to draw');
  const notes: string[] = [];

  // Every solid, once, in the assembly's frame: what the cuts are taken from.
  const solids: { part: BuiltPart; solid: Solid; bounds: ReturnType<GeometryKernel['bounds']> }[] = [];
  for (const part of drawn) {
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

  const details = withNeck.map((p) => sectionOf(kernel, p, solids));

  // ---------------------------------------------------------------- sheet, grid and scale
  // Widest about the neck's axis, since a view is centred on its box and dimensioned off its axis.
  const widest = Math.max(...details.map((d) => d.box.u1 - d.box.u0));
  const tallest = Math.max(...details.map((d) => d.box.v1 - d.box.v0 + 13));
  const layout = (sheet: SheetSize) => {
    const areaW = sheet.width - LEFT_MARGIN - MARGIN - RIGHT_COLUMN;
    const areaH = sheet.height - 2 * MARGIN;
    let best: { cols: number; rows: number; scale: number; cellW: number; cellH: number; slack: number } | null = null;
    for (let cols = 1; cols <= details.length; cols++) {
      const rows = Math.ceil(details.length / cols);
      const cellW = areaW / cols;
      const cellH = areaH / rows;
      const roomW = cellW - 2 * ROOM_SIDE;
      const roomH = cellH - ROOM_TOP - ROOM_BOTTOM;
      const scale = SCALES.find((n) => widest / n <= roomW && tallest / n <= roomH);
      if (scale === undefined) continue;
      // At one scale, the grid whose tighter direction has the most room: no long thin strip of views.
      const slack = Math.min(roomW / (widest / scale), roomH / (tallest / scale));
      if (best === null || scale < best.scale || (scale === best.scale && slack > best.slack)) best = { cols, rows, scale, cellW, cellH, slack };
    }
    return best;
  };
  let chosen: { sheet: SheetSize; cols: number; rows: number; scale: number; cellW: number; cellH: number } | null = null;
  for (const sheet of SHEETS) {
    const fit = layout(sheet);
    if (fit && (fit.scale <= PREFERRED_SCALE || sheet.name === 'A0')) {
      chosen = { sheet, ...fit };
      break;
    }
  }
  if (!chosen) throw new DrawingError(`${details.length} details of up to ${fmt(widest)} × ${fmt(tallest)} mm do not fit an A0 sheet`);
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
  details.forEach((detail, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x0 = frameX + col * cellW;
    const y0 = frameY + row * cellH;
    if (col > 0) line(x0, y0 + 4, x0, y0 + cellH - 4, 'thin');
    if (row > 0) line(x0 + 4, y0, x0 + cellW - 4, y0, 'thin');
    // The view centred on its box between the room left for dimensions and title.
    const { u0, u1, v0, v1 } = detail.box;
    const cx = x0 + (cellW - ROOM_SIDE) / 2;
    const cy = y0 + ROOM_TOP + (cellH - ROOM_TOP - ROOM_BOTTOM) / 2;
    const X = (u: number) => cx + (u - (u0 + u1) / 2) / scale;
    const Y = (v: number) => cy - (v - (v0 + v1) / 2) / scale;
    const P = (q: Point2) => `${X(q[0]).toFixed(2)},${Y(q[1]).toFixed(2)}`;

    // Cut faces, hatched: one path per part, every triangle wound the same way so they fill as one.
    detail.hatched.forEach(({ triangles }, k) => {
      const hatch = HATCHES[k % HATCHES.length]!;
      const id = `h${index}-${k}`;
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

    // The neck's axis, a chain line through the whole view.
    const [uc] = detail.centre;
    line(X(uc), Y(v0) + 3, X(uc), Y(v1) - 3, 'centre');

    const neck = detail.placed.part.neck!;
    const ri = neck.insideRadius;
    const ro = neck.outsideRadius;
    // Bore and outside diameter, stacked above the neck's end.
    const across = (r: number, at: number, label: string) => {
      const y = Y(detail.face) - at;
      line(X(uc - r), Y(detail.face) - 1, X(uc - r), y - 1, 'thin');
      line(X(uc + r), Y(detail.face) - 1, X(uc + r), y - 1, 'thin');
      out.push(`<line x1="${X(uc - r).toFixed(2)}" y1="${y.toFixed(2)}" x2="${X(uc + r).toFixed(2)}" y2="${y.toFixed(2)}" class="dim both"/>`);
      text(X(uc), y - 1.2, label, { anchor: 'middle', size: 2.8 });
    };
    across(ri, 6, `Ø${fmt(2 * ri)} bore`);
    across(ro, 13, `Ø${fmt(2 * ro)} OD`);

    // How far the neck stands out, on the right, from the host's outside surface to its end.
    const right = X(u1) + 8;
    if (detail.hostOutside !== null) {
      const [ya, yb] = [Y(detail.hostOutside), Y(detail.face)];
      line(X(uc + ro) + 1, yb, right + 2, yb, 'thin');
      line(X(u1) + 1, ya, right + 2, ya, 'thin');
      out.push(`<line x1="${right.toFixed(2)}" y1="${ya.toFixed(2)}" x2="${right.toFixed(2)}" y2="${yb.toFixed(2)}" class="dim both"/>`);
      text(right - 1.2, (ya + yb) / 2, fmt(detail.face - detail.hostOutside), { anchor: 'middle', rotate: true, size: 2.8 });
    }

    // What has no line of its own: the wall, the neck's wall, the pad and any stated weld.
    const host = detail.placed.host;
    const hostWall = definition.components.find((c) => c.id === host.componentId)?.dimensions.thickness;
    const lines = [
      `Neck wall ${String(+(ro - ri).toFixed(2))}`,
      ...(hostWall !== undefined ? [`${host.name} wall ${String(hostWall)}`] : []),
      ...(neck.pad ? [`Pad ${fmt(neck.pad.reach - ro)} wide × ${String(neck.pad.thickness)}`] : []),
      ...(neck.inward > 0 ? [`Inward projection ${fmt(neck.inward)}`] : []),
      ...detail.notes,
    ];
    // Beside the view, past its projection dimension, level with the neck's end.
    const notesX = Math.min(right + 6, x0 + cellW - ROOM_SIDE + 2);
    lines.forEach((l, i) => text(notesX, Y(detail.face) + 2 + i * 4, l, { size: 2.4 }));

    const mark = markOf(detail.placed.component.name);
    text(cx, y0 + cellH - ROOM_BOTTOM + 7, `DETAIL ${mark} — ${serviceOf(detail.placed)}`, { anchor: 'middle', size: 3.4, bold: true });
    text(cx, y0 + cellH - ROOM_BOTTOM + 11.5, `SECTION THROUGH ITS AXIS  1:${scale}`, { anchor: 'middle', size: 2.6 });
  });

  // ---------------------------------------------------------------- notes and title block
  const titleY = frameY + frameH - TITLE_BLOCK;
  const skipped = placed.length - withNeck.length;
  const generatedNotes = [
    'Dimensions in mm. Each detail is cut in the plane of its axis and the vessel axis; the near half is removed.',
    'Projection: from the host outside surface to the neck end, measured on the section.',
    'Generated from the vessel definition: not for construction until checked and approved.',
    ...(skipped > 0 ? [`${skipped} opening${skipped === 1 ? '' : 's'} without a neck (supports, attachments) not detailed.`] : []),
    ...notes,
  ];
  page.notes(columnX + 5, titleY - notesHeight(generatedNotes), generatedNotes);
  page.titleBlock(columnX, titleY, 'NOZZLE DETAILS', `1:${scale}`, sheet, options);
  return page.document(sheet, `${options.title ?? 'Vessel'} — nozzle details`, '', patterns.join(''));
}

/**
 * One opening cut through its axis: the solids within reach of it, clipped to a cylinder round its
 * axis, their near halves taken away, projected; and their faces on the plane, triangulated.
 */
function sectionOf(
  kernel: GeometryKernel,
  p: Placed,
  solids: readonly { part: BuiltPart; solid: Solid; bounds: ReturnType<GeometryKernel['bounds']> }[]
): Detail {
  const neck = p.part.neck!;
  const a = p.axis;
  const o = p.origin;
  // The plane holds the neck's axis and the vessel's; a neck along the vessel's axis takes the plane
  // through it and the vessel axis, or the XZ plane where it is the vessel's axis itself.
  const z: Vec3 = [0, 0, 1];
  let n = cross(a, z);
  if (Math.hypot(...n) < 0.1) {
    const radial: Vec3 = [o[0], o[1], 0];
    n = Math.hypot(...radial) > 1 ? cross(a, unit(radial)) : cross(a, [1, 0, 0]);
  }
  n = unit(n);
  // Paper: the neck points up, the plane faces the reader; the camera stands on the near side.
  const up = a;
  const right = unit(cross(n, a));
  const towards = cross(right, up);
  const paper = (q: Vec3): Point2 => [dot(q, right), dot(q, up)];

  const padReach = neck.pad?.reach ?? neck.outsideRadius;
  const margin = Math.max(0.6 * neck.outsideRadius, 40);
  const radius = padReach + margin;
  const below = neck.inward + Math.max(p.opening.depth, 10) + Math.max(0.3 * neck.outsideRadius, 30);
  const above = neck.outward + Math.max(0.3 * neck.outsideRadius, 30);
  const region = kernel.tube({ origin: o, axis: a }, 0, radius, -below, above);
  const reach = 2 * (radius + above + below);
  const near = kernel.tube({ origin: o, axis: towards }, 0, reach, 0, reach);
  // And of the nozzle, only its neck: a pad seen past the plane curves away with its shell, as the
  // shell would. The neck lies wholly inside its own outside radius; the pad wholly outside it.
  const neckOnly = kernel.tube({ origin: o, axis: a }, 0, neck.outsideRadius + 0.5, -below, above);
  const rb = kernel.bounds(region);
  const overlaps = (b: (typeof solids)[number]['bounds']) => [0, 1, 2].every((i) => b.min[i]! <= rb.max[i]! && b.max[i]! >= rb.min[i]!);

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
    try {
      const sheet = kernel.section(piece, o, n);
      const mesh = kernel.tessellate(sheet, tolerance);
      const at = (i: number): Point2 => paper([mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!]);
      const triangles = cut.get(part) ?? [];
      for (let t = 0; t < mesh.indices.length; t += 3) triangles.push([at(mesh.indices[t]!), at(mesh.indices[t + 1]!), at(mesh.indices[t + 2]!)]);
      cut.set(part, triangles);
      // Every cut face is outlined from its own edges: a pad's is drawn by nothing else.
      const l = mesh.lines;
      for (let i = 0; i + 5 < l.length; i += 6) outline.push([paper([l[i]!, l[i + 1]!, l[i + 2]!]), paper([l[i + 3]!, l[i + 4]!, l[i + 5]!])]);
    } catch {
      notes.push(`${part.name}: its cut faces could not be found, so they are not hatched.`);
    }
    // Only the nozzle is drawn beyond the plane. Everything else is shown by its cut faces alone:
    // a shell seen past the plane curves away from it, and on paper that curve is a wide arc under
    // the neck that belongs to no dimension of the detail.
    if (part !== p.part) continue;
    try {
      const half = kernel.cut(kernel.intersect(piece, neckOnly), [near]);
      if (kernel.volume(half) > 1e-3) far.push(half);
    } catch {
      notes.push(`${part.name}: could not be halved, so it is not drawn.`);
    }
  }
  const projected = far.length > 0 ? kernel.project!(far, towards, right, tolerance) : { visible: [], hidden: [] };
  const view = { visible: [...projected.visible, ...outline] };

  // The host first, then the neck, then whatever else the cut met: each hatched its own way.
  const order = (part: BuiltPart) => (part === p.host ? 0 : part === p.part ? 1 : 2);
  const hatched = [...cut.entries()].sort((x, y) => order(x[0]) - order(y[0])).map(([part, triangles]) => ({ part, triangles }));

  const centre = paper(o);
  const neckCut = extent((cut.get(p.part) ?? []).flat());
  const face = neckCut ? neckCut.v1 : centre[1] + neck.outward;
  // The host's outside surface beside the neck: the highest point of its cut faces beyond the pad.
  const beside = extent((cut.get(p.host) ?? []).flat().filter((q) => Math.abs(q[0] - centre[0]) > padReach + 1));
  const hostOutside = beside ? beside.v1 : null;

  const box = extent([...view.visible.flat(), ...hatched.flatMap((h) => h.triangles.flat())]) ?? {
    u0: centre[0] - radius,
    u1: centre[0] + radius,
    v0: centre[1] - below,
    v1: centre[1] + above,
  };
  return { placed: p, visible: view.visible, hatched, centre, face, hostOutside, box, notes };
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
