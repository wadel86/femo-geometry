// STEP import: a vessel read back from the solids of a STEP file, as a definition the modeller
// can build, edit and calculate.
//
// Nothing here trusts a name, a layer or a product structure: a file from another CAD system
// carries none of ours. What it does carry, whatever made it, is exact surfaces, and a pressure
// vessel is a set of surfaces of revolution about one axis with necks set through them. So the
// recognition works on geometry alone, in four steps:
//
//   1. THE AXIS — the line most of the surface area turns about. Every cylinder, cone, sphere,
//      torus and revolved face names an axis; weighted by area, the vessel's own wins outright.
//   2. THE RUN — the faces that turn about that axis all the way round (≥ 300°: a hole does not
//      shorten a face's angle, only its area) and face the cavity. Read along their meridians,
//      they chain end to end from one pole to the other; each link is classified by its meridian
//      — straight and parallel to the axis a course, straight and sloping a cone, curved a head —
//      and its wall thickness is measured square to it, out to the nearest outward-facing face.
//   3. THE HEADS — the curved meridian at each end, tested against an ellipse first (a hemisphere
//      is the ellipse whose height is its radius) and a torisphere second, from the meridian's
//      own curvature: crown radius at the pole, knuckle radius at the tangent line. A cylinder in
//      the same solid as a head, at its tangent radius, is its straight flange.
//   4. THE NOZZLES — every other axis that cylinders turn about, and the vessel's own axis beyond
//      the poles. The bore is the smallest cylinder facing its own axis, the neck's outside the
//      next one facing away, a wider short one the pad's edge. Where the neck's axis crosses the
//      vessel's outside surface, and at what angle to it, decides the host, the anchor and the
//      geometry: radial, hillside, angled, perpendicular or axial (§4.5's five).
//   5. WHAT STANDS ON IT — a lug is plates bearing on a course's outside: its faces there are
//      patches of that course's outside surface, and its planes give the rest — the gussets'
//      four sides facing round the vessel, the base plate's underside, the gussets' feet and their
//      tops facing along it — whether the file gives it as three plates or one welded solid. A
//      lug's distance to the nearest discontinuity is in no surface, so `measuredInto` measures it
//      off the vessel read, as the layout does. What has no bore through any of its axes is a
//      valve, a relief device or an instrument, and is said once as that, however it was drawn.
//
// What is not read is said, never guessed: a solid none of whose faces was used is reported with
// where it is, and a neck whose axis fits none of the five geometries is reported with why.
import type { AssemblyBuilder } from '../assembly/buildAssembly.ts';
import type { AssemblyDefinition, ComponentDefinition, Placement } from '../definition.ts';
import type { FaceGeometry, GeometryKernel, Solid, Vec3 } from '../kernel/GeometryKernel.ts';
import { derivePorts } from '../ports/ports.ts';
import { deriveZones } from '../ports/zones.ts';

/** Rows round a face: enough to tell a whole turn from a patch. */
const NU = 13;
/** Samples along a meridian: enough to fit a head's profile, and to find its curvature. */
const NV = 41;
/** A face going at least this far round the axis is a wall; anything less is a patch of one. */
const WHOLE_TURN = 300;
const DEG = 180 / Math.PI;

/** Raised when the file holds nothing a vessel can be read from. */
export class ImportError extends Error {}

/** The vessel's own frame: azimuth 0 along `reference`, heights along `axis` from `origin`. */
export interface VesselFrame {
  readonly origin: Vec3;
  readonly axis: Vec3;
  readonly reference: Vec3;
}

export interface ReadPart {
  readonly id: string;
  readonly kind: string;
  /** What it was read from, in words: the surfaces and the figures taken off them. */
  readonly evidence: string;
}

export interface NotRead {
  readonly what: string;
  readonly why: string;
  /** Indices into the file's solids, in the order the file gives them. */
  readonly solids: readonly number[];
}

export interface Recognition {
  readonly definition: AssemblyDefinition;
  readonly frame: VesselFrame;
  readonly solids: number;
  readonly read: readonly ReadPart[];
  readonly notRead: readonly NotRead[];
}

// ─── vectors ──────────────────────────────────────────────────────────────────────────────────

type P2 = readonly [number, number];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => scale(a, 1 / length(a));
/** Rounded for the definition: a thousandth of a millimetre, or of a degree. */
const round = (x: number) => Math.round(x * 1000) / 1000 + 0;
const azimuthOf = (degrees: number) => round(((degrees % 360) + 360) % 360) % 360;

/** Distance from a point to a line. */
const offLine = (point: Vec3, origin: Vec3, direction: Vec3) => {
  const d = sub(point, origin);
  return length(sub(d, scale(direction, dot(d, direction))));
};

/** Into the vessel's frame: a point, and a direction (a normal, a neck's axis). */
interface Into {
  readonly local: (p: Vec3) => Vec3;
  readonly turn: (d: Vec3) => Vec3;
}

// ─── what is sampled off each face ────────────────────────────────────────────────────────────

interface Sampled {
  readonly solid: number;
  readonly face: FaceGeometry;
  readonly points: readonly (readonly Vec3[])[];
  readonly normals: readonly (readonly Vec3[])[];
}

/** A surface turning about the vessel's axis, read in the meridian plane. */
interface Wall {
  readonly sampled: Sampled;
  /**
   * Every face on this one meridian: a surface a CAD system split at its seam, or round a
   * hole, is one wall, its turn the sum of theirs.
   */
  readonly members: readonly Sampled[];
  /** (r, z) from one end of the face to the other, as the surface's v runs. */
  readonly meridian: readonly P2[];
  /** How far round the axis the face goes, degrees. */
  readonly turn: number;
  /** +1 facing away from the axis (an outside), −1 facing it (an inside). */
  readonly facing: 1 | -1;
}

type Shape =
  | { readonly kind: 'cylinder'; readonly radius: number }
  | { readonly kind: 'cone' }
  | { readonly kind: 'curved' };

/** A link of the run: one wall, or several of one solid with the same shape, end to end. */
interface Link {
  readonly walls: Wall[];
  /** Upward: z never decreases along it, or the run turns back on itself. */
  readonly meridian: P2[];
  readonly shape: Shape;
  readonly solid: number;
}

// ─── recognition ──────────────────────────────────────────────────────────────────────────────

/** A vessel read from the solids of a STEP file. */
export function recogniseVessel(kernel: GeometryKernel, solids: readonly Solid[]): Recognition {
  if (solids.length === 0) throw new ImportError('The file holds no solid: a vessel is read from its solids');
  const sampled: Sampled[] = [];
  const planes: { solid: number; face: FaceGeometry }[] = [];
  let size = 0;
  for (const [index, solid] of solids.entries()) {
    for (const face of kernel.topology(solid).faces) {
      size = Math.max(size, ...face.bounds.max.map(Math.abs), ...face.bounds.min.map(Math.abs));
      if (face.surface === 'plane') {
        planes.push({ solid: index, face });
        continue;
      }
      const grid = kernel.surfaceGrid(solid, face.id, NU, NV);
      if (grid) sampled.push({ solid: index, face, points: grid.points, normals: grid.normals });
    }
  }
  const tol = Math.max(0.01, 1e-6 * size);
  const frame = axisOf(sampled, tol);
  const across = cross(frame.axis, frame.reference);
  const turn = (d: Vec3): Vec3 => [dot(d, frame.reference), dot(d, across), dot(d, frame.axis)];
  const local = (p: Vec3): Vec3 => turn(sub(p, frame.origin));
  const into: Into = { local, turn };
  const used = new Set<number>();
  const read: ReadPart[] = [];
  const notRead: NotRead[] = [];

  // 2. The walls: every face that is a surface of revolution about the vessel's axis.
  const faces: Wall[] = [];
  const others: Sampled[] = [];
  for (const s of sampled) {
    const wall = asWall(s, into, tol);
    if (wall) faces.push(wall);
    else others.push(s);
  }
  const walls = combined(faces, tol);
  const whole = walls.filter((w) => w.turn >= WHOLE_TURN);
  const insides = whole.filter((w) => w.facing < 0);
  const outsides = whole.filter((w) => w.facing > 0);
  const run = chainOf(insides, tol);
  if (run.length === 0) throw new ImportError('No wall turns all the way round the axis facing in: there is no cavity to read a vessel from');
  const zLow = run[0]!.meridian[0]![1];
  const zHigh = run.at(-1)!.meridian.at(-1)![1];

  // 2–3. The parts of the run, bottom to top.
  const parts = partsOf(run, outsides, tol);
  const components: ComponentDefinition[] = [];
  const reversed: string[] = [];
  const counters: Record<string, number> = {};
  const nextId = (prefix: string) => `${prefix}${(counters[prefix] = (counters[prefix] ?? 0) + 1)}`;
  for (const [position, part] of parts.entries()) {
    if (part.kind === null) {
      notRead.push({ what: part.what, why: part.why, solids: part.solids });
      continue;
    }
    const id = nextId(part.prefix);
    part.id = id;
    for (const solid of part.solids) used.add(solid);
    components.push({ id, name: `${id} ${part.label}`, kind: part.kind, position, hostId: null, dimensions: part.dimensions });
    if (part.reversed) reversed.push(id);
    read.push({ id, kind: part.kind, evidence: part.evidence });
  }
  const unreadPart = parts.find((p) => p.kind === null);
  if (unreadPart) {
    // A run with a hole in it would be stacked wrong: everything above the hole would drop.
    throw new ImportError(`The run is not read whole — ${unreadPart.what}: ${unreadPart.why}`);
  }
  const profiles = profilesOf(parts);

  // 4. The nozzles: other axes, and the vessel's own beyond its poles.
  const necks = necksOf(others, walls, run, zLow, zHigh, into, tol);
  const placements: Record<string, Placement> = {};
  const nozzles: { component: ComponentDefinition; placement: Placement; key: [number, number]; evidence: string; solids: number[] }[] = [];
  const solidNecks: Neck[] = [];
  for (const neck of necks) {
    const result = nozzleOf(neck, parts, profiles, walls, tol);
    if ('noBore' in result) {
      solidNecks.push(neck);
      continue;
    }
    if ('why' in result) {
      notRead.push({ what: result.what, why: result.why, solids: neck.solids });
      continue;
    }
    nozzles.push({ ...result, solids: neck.solids });
  }
  nozzles.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1]);
  for (const [index, nozzle] of nozzles.entries()) {
    const id = `N${index + 1}`;
    components.push({ ...nozzle.component, id, name: `${id} nozzle`, position: parts.length + index });
    placements[id] = nozzle.placement;
    for (const solid of nozzle.solids) used.add(solid);
    read.push({ id, kind: nozzle.component.kind, evidence: nozzle.evidence });
  }

  // What has the vessel's surfaces round it but no bore through it: a valve, a relief device, an
  // instrument — drawn with several cylinders about several axes, and still one thing standing on
  // the vessel. Said once, as that thing, rather than once per axis as a neck that lost its bore.
  const pointsOf = solidPoints(kernel, solids, sampled, planes, local);
  const gap = Math.max(1, 10 * tol);
  const fittingSolids = [...new Set(solidNecks.flatMap((n) => n.solids))].filter((s) => !used.has(s));
  for (const group of touching(fittingSolids, pointsOf, gap)) {
    const axes = solidNecks.filter((n) => n.solids.some((s) => group.includes(s))).length;
    notRead.push({
      what: `a fitting with no bore (solid${group.length > 1 ? 's' : ''} ${group.map((s) => s + 1).join(', ')})`,
      why:
        `no cylinder about ${axes > 1 ? `any of its ${axes} axes` : 'its axis'} faces that axis, so nothing passes through it: ` +
        `a valve, a relief device or an instrument is not a nozzle, and what it is set at is in no surface — add it in the modeller; ` +
        `it lies ${boxOf(group.flatMap(pointsOf))}`,
      solids: group,
    });
  }

  // The supports: plates bearing on a course's outside, read by the planes they are made of.
  const lugs: { component: ComponentDefinition; placement: Placement; key: [number, number, number]; evidence: string; solids: number[] }[] = [];
  const candidates = solids.map((_, index) => index).filter((index) => !used.has(index) && !notRead.some((n) => n.solids.includes(index)));
  for (const group of touching(candidates, pointsOf, gap)) {
    const result = lugOf(group, kernel, solids, sampled, planes, parts, into, tol);
    if (result === null) continue;
    if ('why' in result) {
      notRead.push({ what: result.what, why: result.why, solids: group });
      continue;
    }
    lugs.push({ ...result, solids: group });
  }
  lugs.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2]);
  for (const [index, lug] of lugs.entries()) {
    const id = `L${index + 1}`;
    components.push({ ...lug.component, id, name: `${id} lug`, position: parts.length + nozzles.length + index });
    placements[id] = lug.placement;
    for (const solid of lug.solids) used.add(solid);
    read.push({ id, kind: lug.component.kind, evidence: lug.evidence });
  }

  const unused = solids.map((_, index) => index).filter((index) => !used.has(index) && !notRead.some((n) => n.solids.includes(index)));
  for (const index of unused) {
    const box = boundsOfSolid(sampled, index, local);
    notRead.push({
      what: `solid ${index + 1}`,
      why: box
        ? `none of its faces is a wall of the vessel or a nozzle's neck; it lies ${box}`
        : 'it has only plane faces, and a vessel is read from its surfaces of revolution',
      solids: [index],
    });
  }

  return {
    definition: { components, placements, reversed },
    frame,
    solids: solids.length,
    read,
    notRead,
  };
}

// ─── 1. the axis ──────────────────────────────────────────────────────────────────────────────

function axisOf(sampled: readonly Sampled[], tol: number): VesselFrame {
  const lines: { origin: Vec3; axis: Vec3; area: number }[] = [];
  for (const { face } of sampled) {
    if (!face.axis || !(face.area > 0)) continue;
    const axis = unit(face.axis.axis);
    const line = lines.find((l) => Math.abs(dot(l.axis, axis)) > 1 - 1e-9 && offLine(face.axis!.origin, l.origin, l.axis) < 10 * tol);
    if (line) line.area += face.area;
    else lines.push({ origin: face.axis.origin, axis, area: face.area });
  }
  const best = lines.sort((a, b) => b.area - a.area)[0];
  if (!best) throw new ImportError('No face turns about an axis: a vessel is read from its surfaces of revolution');
  // Up is +Z where the axis has any Z in it, else +X, else +Y: a file's own up, wherever it has one.
  const sign = [2, 0, 1].map((i) => best.axis[i]!).find((c) => Math.abs(c) > 1e-9)! > 0 ? 1 : -1;
  const axis = scale(best.axis, sign);
  // Azimuth 0 along the file's +X, square to the axis; along +Y for a vessel lying along X.
  const world: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const reference = unit(sub(world, scale(axis, dot(world, axis))));
  // The foot of the world origin on the axis: heights are relative, and this keeps them small.
  const origin = sub(best.origin, scale(axis, dot(best.origin, axis)));
  return { origin, axis, reference };
}

// ─── 2. walls and the run ─────────────────────────────────────────────────────────────────────

function asWall(s: Sampled, into: Into, tol: number): Wall | null {
  const rows = s.points.map((row) => row.map(into.local));
  // A surface of revolution about the axis: every row the same meridian.
  for (let j = 0; j < NV; j++) {
    const r0 = Math.hypot(rows[0]![j]![0], rows[0]![j]![1]);
    const z0 = rows[0]![j]![2];
    for (const row of rows) {
      if (Math.abs(Math.hypot(row[j]![0], row[j]![1]) - r0) > tol || Math.abs(row[j]![2] - z0) > tol) return null;
    }
  }
  const meridian = rows[0]!.map((p): P2 => [Math.hypot(p[0], p[1]), p[2]]);
  // On the axis itself the angle is meaningless: measure it where the face is furthest out.
  const j = meridian.reduce((best, p, i) => (p[0] > meridian[best]![0] ? i : best), 0);
  if (!(meridian[j]![0] > tol)) return null;
  let turn = 0;
  for (let i = 1; i < NU; i++) {
    const a = Math.atan2(rows[i - 1]![j]![1], rows[i - 1]![j]![0]);
    const b = Math.atan2(rows[i]![j]![1], rows[i]![j]![0]);
    let step = Math.abs(b - a);
    if (step > Math.PI) step = 2 * Math.PI - step;
    turn += step * DEG;
  }
  // Facing: the normal's component along the outward radius, where the face is furthest out.
  const p = rows[0]![j]!;
  const n = s.normals[0]![j]!;
  const radial = unit([p[0], p[1], 0]);
  const nLocal = into.turn(n);
  const facing = nLocal[0] * radial[0] + nLocal[1] * radial[1];
  if (Math.abs(facing) < 1e-3) return null;
  return { sampled: s, members: [s], meridian, turn, facing: facing > 0 ? 1 : -1 };
}

/** Faces on one meridian, facing one way, as one wall going as far round as all of them. */
function combined(walls: readonly Wall[], tol: number): Wall[] {
  const near = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 10 * tol;
  const same = (a: Wall, b: Wall) => {
    if (a.facing !== b.facing) return false;
    const [m, n] = [a.meridian, b.meridian];
    const mid = (x: readonly P2[]) => x[Math.floor(x.length / 2)]!;
    return (near(m[0]!, n[0]!) && near(m.at(-1)!, n.at(-1)!) || near(m[0]!, n.at(-1)!) && near(m.at(-1)!, n[0]!)) && near(mid(m), mid(n));
  };
  const out: Wall[] = [];
  for (const wall of walls) {
    const index = out.findIndex((w) => same(w, wall));
    if (index < 0) out.push(wall);
    else out[index] = { ...out[index]!, members: [...out[index]!.members, wall.sampled], turn: Math.min(360, out[index]!.turn + wall.turn) };
  }
  return out;
}

/**
 * The inside walls chained end to end, from one pole to the other: the longest chain along the
 * axis. A pole nozzle's bore faces the axis too, but it starts at the neck's end, not where the
 * head's inside stops, so it is left out of the chain and found as a nozzle.
 */
function chainOf(insides: readonly Wall[], tol: number): Link[] {
  const join = 50 * tol;
  const upward = insides.map((w) => {
    const m = [...w.meridian];
    if (m[0]![1] > m.at(-1)![1] || (Math.abs(m[0]![1] - m.at(-1)![1]) < tol && m[0]![0] < m.at(-1)![0])) m.reverse();
    return { wall: w, meridian: m };
  });
  const near = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < join;
  let best: typeof upward = [];
  for (const start of upward) {
    const chain = [start];
    const left = new Set(upward.filter((w) => w !== start));
    for (;;) {
      const end = chain.at(-1)!.meridian.at(-1)!;
      const next = [...left].find((w) => near(w.meridian[0]!, end));
      if (!next) break;
      chain.push(next);
      left.delete(next);
    }
    const extent = (c: typeof upward) => c.at(-1)!.meridian.at(-1)![1] - c[0]!.meridian[0]![1];
    if (best.length === 0 || extent(chain) > extent(best) + tol) best = chain;
  }
  // Links: each wall its own, never merged end to end — an edge across a surface is where two
  // parts met, even in a body fused since. A head's crown and knuckle are the one exception.
  const links: Link[] = [];
  for (const { wall, meridian } of best) {
    const shape = shapeOf(meridian, 5 * tol);
    const last = links.at(-1);
    if (last && last.solid === wall.sampled.solid && last.shape.kind === 'curved' && shape.kind === 'curved') {
      // A torisphere's crown and knuckle: one curved link.
      last.walls.push(wall);
      last.meridian.push(...meridian.slice(1));
    } else {
      links.push({ walls: [wall], meridian: [...meridian], shape, solid: wall.sampled.solid });
    }
  }
  // A pole nozzle's bore continues the chain past the pole, through the neck's end where it meets
  // the head: what lies beyond the curved link closing towards the axis at each end is a nozzle's.
  const closes = (l: Link) => l.shape.kind === 'curved' && Math.min(...l.meridian.map((p) => p[0])) < 0.6 * Math.max(...l.meridian.map((p) => p[0]));
  const first = links.findIndex(closes);
  const last = links.findLastIndex(closes);
  const bottomHead = first >= 0 && links[first]!.meridian[0]![0] < links[first]!.meridian.at(-1)![0];
  const topHead = last >= 0 && links[last]!.meridian[0]![0] > links[last]!.meridian.at(-1)![0];
  return links.slice(bottomHead ? first : 0, topHead ? last + 1 : links.length);
}

function shapeOf(meridian: readonly P2[], tol: number): Shape {
  const [a, b] = [meridian[0]!, meridian.at(-1)!];
  const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const straight = meridian.every((p) => Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / span < tol);
  if (!straight) return { kind: 'curved' };
  if (Math.abs(b[0] - a[0]) < tol) return { kind: 'cylinder', radius: (a[0] + b[0]) / 2 };
  return { kind: 'cone' };
}

// ─── 2–3. the parts of the run ────────────────────────────────────────────────────────────────

interface RunPart {
  id?: string;
  readonly kind: string | null;
  readonly prefix: string;
  readonly label: string;
  readonly dimensions: Record<string, number>;
  readonly reversed: boolean;
  readonly solids: number[];
  readonly evidence: string;
  /** Lower and upper ends of the inside, along the axis: the tangent line for a head. */
  readonly z: readonly [number, number];
  readonly geometry: PartGeometry | null;
  readonly what: string;
  readonly why: string;
}

/** What a part's inside and outside look like, in the meridian plane, for crossing necks with. */
type PartGeometry =
  | { readonly kind: 'cylinder'; readonly radius: number; readonly thickness: number }
  | { readonly kind: 'cone'; readonly r0: number; readonly r1: number; readonly thickness: number }
  | {
      readonly kind: 'head';
      /** +1 closing the top of the vessel, −1 the bottom. */
      readonly facing: 1 | -1;
      readonly tangent: number;
      readonly radius: number;
      readonly thickness: number;
      /** Inside meridian from the tangent line to the pole, (ρ, h) with h measured away from the tangent line; the unit outward normal at each point. */
      readonly inside: readonly { readonly at: P2; readonly normal: P2 }[];
    };

function partsOf(run: readonly Link[], outsides: readonly Wall[], tol: number): RunPart[] {
  const parts: RunPart[] = [];
  const outsideMeridians = outsides.map((w) => w.meridian);
  const thicknessAt = (meridian: readonly P2[]): number => {
    // Square to the inside at its middle, into the metal, out to the nearest outside.
    const i = Math.floor(meridian.length / 2);
    const p = meridian[i]!;
    const q = meridian[Math.min(i + 1, meridian.length - 1)]!;
    const o = meridian[Math.max(i - 1, 0)]!;
    const t = [q[0] - o[0], q[1] - o[1]];
    const n = Math.hypot(t[0]!, t[1]!);
    // Upward along the meridian, the metal is on the right: (t_z, −t_r).
    const into: P2 = [t[1]! / n, -t[0]! / n];
    return rayToPolylines(p, into, outsideMeridians);
  };
  const thicknessAcross = (p: P2) => rayToPolylines(p, [1, 0], outsideMeridians);
  const solidsOf = (links: readonly Link[]) => [...new Set(links.flatMap((l) => l.walls.flatMap((w) => w.members.map((m) => m.solid))))];

  // A head's straight flange: the cylinder beside it, at its tangent radius, made in the same
  // solid. Where the solid is the whole vessel fused, being in it says nothing, and only a
  // cylinder short beside the head's radius is taken for its flange.
  const flangeOf = (head: Link, beside: Link | undefined, index: number): Link | undefined => {
    if (!beside || beside.shape.kind !== 'cylinder' || beside.solid !== head.solid) return undefined;
    const radius = beside.shape.radius;
    const fused = run.some((l, i) => l.solid === head.solid && l !== head && l !== beside && i !== index);
    const length = Math.abs(beside.meridian.at(-1)![1] - beside.meridian[0]![1]);
    return fused && length > 0.25 * radius ? undefined : beside;
  };
  let first = 0;
  let last = run.length - 1;
  const heads: { at: 'bottom' | 'top'; links: Link[]; flange?: Link; fused: boolean }[] = [];
  if (run[first]!.shape.kind === 'curved') {
    const flange = flangeOf(run[first]!, run[first + 1], first);
    heads.push({ at: 'bottom', links: [run[first]!], ...(flange ? { flange } : {}), fused: run.every((l) => l.solid === run[first]!.solid) });
    first += flange ? 2 : 1;
  }
  if (last >= first && run[last]!.shape.kind === 'curved') {
    const before = last - 1 >= first ? run[last - 1] : undefined;
    const flange = flangeOf(run[last]!, before, last);
    heads.push({ at: 'top', links: [run[last]!], ...(flange ? { flange } : {}), fused: run.every((l) => l.solid === run[last]!.solid) });
    last -= flange ? 2 : 1;
  }

  const bottom = heads.find((h) => h.at === 'bottom');
  if (bottom) parts.push(headPart(bottom, thicknessAt, thicknessAcross, solidsOf, tol));
  else parts.push(...openEnd('bottom', run[0]!, solidsOf));
  for (let i = first; i <= last; i++) {
    const link = run[i]!;
    const [a, b] = [link.meridian[0]!, link.meridian.at(-1)!];
    const thickness = thicknessAt(link.meridian);
    const solids = solidsOf([link]);
    if (link.shape.kind === 'cylinder') {
      const r = link.shape.radius;
      parts.push({
        kind: 'cylindrical_shell',
        prefix: 'S',
        label: 'course',
        dimensions: { inside_diameter: round(2 * r), thickness: round(thickness), course_length: round(b[1] - a[1]) },
        reversed: false,
        solids,
        evidence: `inside cylinder Ø${fmt(2 * r)} over ${fmt(b[1] - a[1])}, outside ${fmt(thickness)} further out`,
        z: [a[1], b[1]],
        geometry: { kind: 'cylinder', radius: r, thickness },
        what: '',
        why: '',
      });
    } else if (link.shape.kind === 'cone') {
      const large = Math.max(a[0], b[0]);
      const small = Math.min(a[0], b[0]);
      const angle = Math.atan2(large - small, b[1] - a[1]) * DEG;
      const reversed = b[0] > a[0];
      parts.push({
        kind: 'conical_shell',
        prefix: 'C',
        label: 'cone',
        dimensions: {
          inside_diameter: round(2 * large),
          small_end_diameter: round(2 * small),
          half_apex_angle: round(angle),
          thickness: round(thickness),
        },
        reversed,
        solids,
        evidence: `inside cone Ø${fmt(2 * large)} to Ø${fmt(2 * small)} at ${fmt(angle)}° to the axis${reversed ? ', small end down' : ''}, ${fmt(thickness)} thick square to it`,
        z: [a[1], b[1]],
        geometry: { kind: 'cone', r0: a[0], r1: b[0], thickness },
        what: '',
        why: '',
      });
    } else {
      parts.push({
        kind: null,
        prefix: '',
        label: '',
        dimensions: {},
        reversed: false,
        solids,
        evidence: '',
        z: [a[1], b[1]],
        geometry: null,
        what: `a curved wall between ${fmt(a[1])} and ${fmt(b[1])} along the axis`,
        why: 'a knuckle or a sphere inside the run is not read yet: only a course, a cone and a head at either end are',
      });
    }
  }
  const top = heads.find((h) => h.at === 'top');
  if (top) parts.push(headPart(top, thicknessAt, thicknessAcross, solidsOf, tol));
  else parts.push(...openEnd('top', run.at(-1)!, solidsOf));
  return parts;
}

function openEnd(at: 'bottom' | 'top', link: Link, solidsOf: (links: readonly Link[]) => number[]): RunPart[] {
  return [
    {
      kind: null,
      prefix: '',
      label: '',
      dimensions: {},
      reversed: false,
      solids: solidsOf([link]),
      evidence: '',
      z: [0, 0],
      geometry: null,
      what: `the ${at} of the vessel`,
      why: 'it is not closed by a formed head: a flat end, a flange or an open pipe is not read yet',
    },
  ];
}

function headPart(
  head: { at: 'bottom' | 'top'; links: Link[]; flange?: Link; fused: boolean },
  thicknessAt: (m: readonly P2[]) => number,
  thicknessAcross: (p: P2) => number,
  solidsOf: (links: readonly Link[]) => number[],
  tol: number
): RunPart {
  const facing: 1 | -1 = head.at === 'top' ? 1 : -1;
  // From the tangent line to the pole: upward for the top head, downward for the bottom one.
  const meridian = head.links.flatMap((l) => l.meridian);
  const fromTangent = facing > 0 ? meridian : [...meridian].reverse();
  const tangent = fromTangent[0]![1];
  const a = fromTangent[0]![0];
  const points = fromTangent.map(([r, z]): P2 => [r, (z - tangent) * facing]);
  // Square to the wall at the tangent line, where the inside runs parallel to the axis: the
  // outside is met at a vertex of its sampled meridian there, not on a chord across its curve.
  const thickness = head.flange ? thicknessAt(head.flange.meridian) : thicknessAcross(fromTangent[0]!);
  const flange = head.flange ? head.flange.meridian.at(-1)![1] - head.flange.meridian[0]![1] : 0;
  const solids = solidsOf(head.flange ? [...head.links, head.flange] : head.links);
  const zRange: [number, number] =
    facing > 0 ? [tangent - flange, tangent + 1] : [tangent - 1, tangent + flange];
  const label = head.at === 'top' ? 'top head' : 'bottom head';
  const common = { prefix: 'H', label, reversed: false, solids, z: zRange, what: '', why: '' };
  const flangeText =
    flange > 0 ? `, straight flange ${fmt(flange)}${head.fused ? ' (one fused body: a short cylinder beside the head is taken for its flange)' : ''}` : '';

  const ellipse = ellipseOf(points, a, tol);
  if (ellipse !== null) {
    const hemisphere = Math.abs(ellipse - a) < 10 * tol;
    const geometry = headGeometry(facing, tangent, a, thickness, (n) => ellipsePoints(a, ellipse, n));
    if (hemisphere) {
      return {
        ...common,
        kind: 'hemispherical_head',
        dimensions: { inside_diameter: round(2 * a), thickness: round(thickness), straight_flange_length: round(flange) },
        evidence: `inside a half sphere of radius ${fmt(a)}, ${fmt(thickness)} thick${flangeText}`,
        geometry,
      };
    }
    return {
      ...common,
      kind: 'ellipsoidal_head',
      dimensions: { inside_diameter: round(2 * a), head_height: round(ellipse), thickness: round(thickness), straight_flange_length: round(flange) },
      evidence: `inside a half ellipse ${fmt(a)} by ${fmt(ellipse)} (${fmt(a / ellipse)}:1), ${fmt(thickness)} thick${flangeText}`,
      geometry,
    };
  }
  const tori = torisphereOf(points, a, tol);
  if (tori !== null) {
    const geometry = headGeometry(facing, tangent, a, thickness, (n) => torispherePoints(a, tori.crown, tori.knuckle, n));
    return {
      ...common,
      kind: 'torispherical_head',
      dimensions: {
        inside_diameter: round(2 * a),
        crown_radius: round(tori.crown),
        knuckle_radius: round(tori.knuckle),
        thickness: round(thickness),
        straight_flange_length: round(flange),
      },
      evidence: `inside a torisphere, crown R ${fmt(tori.crown)} and knuckle r ${fmt(tori.knuckle)}, ${fmt(thickness)} thick${flangeText}`,
      geometry,
    };
  }
  return {
    ...common,
    kind: null,
    dimensions: {},
    evidence: '',
    geometry: null,
    what: `the ${label}`,
    why: `its inside meridian is neither an ellipse nor a torisphere about the axis at Ø${fmt(2 * a)}`,
  };
}

/** The ellipse through the meridian, (ρ/a)² + (h/b)² = 1: its height b, or null where it is none. */
function ellipseOf(points: readonly P2[], a: number, tol: number): number | null {
  const heights = points.filter(([r, h]) => r < 0.95 * a && h > tol).map(([r, h]) => h / Math.sqrt(1 - (r / a) ** 2));
  if (heights.length < 5) return null;
  const b = [...heights].sort((x, y) => x - y)[Math.floor(heights.length / 2)]!;
  const fits = points.every(([r, h]) => {
    // Distance from the ellipse, approximately: the algebraic residual over the gradient.
    const f = (r / a) ** 2 + (h / b) ** 2 - 1;
    const g = 2 * Math.hypot(r / (a * a), h / (b * b));
    return Math.abs(f / g) < 10 * tol;
  });
  return fits ? b : null;
}

/**
 * The torisphere through the meridian: the crown radius read from the curvature by the pole, the
 * knuckle radius from the curvature by the tangent line, and every point then on one circle or
 * the other.
 */
function torisphereOf(points: readonly P2[], a: number, tol: number): { crown: number; knuckle: number } | null {
  const radii: { at: number; radius: number }[] = [];
  for (let i = 1; i + 1 < points.length; i++) {
    const radius = circleThrough(points[i - 1]!, points[i]!, points[i + 1]!);
    if (Number.isFinite(radius)) radii.push({ at: i / (points.length - 1), radius });
  }
  const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)]!;
  const nearTangent = radii.filter((r) => r.at < 0.15).map((r) => r.radius);
  const nearPole = radii.filter((r) => r.at > 0.85).map((r) => r.radius);
  if (nearTangent.length === 0 || nearPole.length === 0) return null;
  const knuckle = median(nearTangent);
  const crown = median(nearPole);
  if (!(crown > a - knuckle && knuckle < a)) return null;
  const drop = Math.sqrt((crown - knuckle) ** 2 - (a - knuckle) ** 2);
  const fits = points.every(([r, h]) => {
    const onKnuckle = Math.abs(Math.hypot(r - (a - knuckle), h) - knuckle);
    const onCrown = Math.abs(Math.hypot(r, h + drop) - crown);
    return Math.min(onKnuckle, onCrown) < 20 * tol;
  });
  return fits ? { crown, knuckle } : null;
}

function circleThrough(a: P2, b: P2, c: P2): number {
  const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
  const ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  return area2 > 1e-12 ? (ab * bc * ca) / (2 * area2) : Infinity;
}

/** Quarter ellipse from the tangent line (a, 0) to the pole (0, b), with its outward normals. */
function ellipsePoints(a: number, b: number, n: number) {
  return Array.from({ length: n }, (_, i) => {
    const phi = (i / (n - 1)) * (Math.PI / 2);
    const g: P2 = [Math.cos(phi) / a, Math.sin(phi) / b];
    const k = Math.hypot(g[0], g[1]);
    return { at: [a * Math.cos(phi), b * Math.sin(phi)] as P2, normal: [g[0] / k, g[1] / k] as P2 };
  });
}

/** Knuckle then crown, from the tangent line to the pole, with their outward normals. */
function torispherePoints(a: number, crown: number, knuckle: number, n: number) {
  const drop = Math.sqrt((crown - knuckle) ** 2 - (a - knuckle) ** 2);
  const joint = Math.atan2(drop, a - knuckle);
  const out: { at: P2; normal: P2 }[] = [];
  for (let i = 0; i < n; i++) {
    const phi = (i / (n - 1)) * (Math.PI / 2);
    const normal: P2 = [Math.cos(phi), Math.sin(phi)];
    const at: P2 =
      phi <= joint
        ? [a - knuckle + knuckle * normal[0], knuckle * normal[1]]
        : [crown * normal[0], crown * normal[1] - drop];
    out.push({ at, normal });
  }
  return out;
}

function headGeometry(facing: 1 | -1, tangent: number, radius: number, thickness: number, curve: (n: number) => { at: P2; normal: P2 }[]): PartGeometry {
  // Fine enough that a chord's sag is a hundred-thousandth of a millimetre on a 2 m head.
  return { kind: 'head', facing, tangent, radius, thickness, inside: curve(2881) };
}

/** Distance from p along a unit direction to the nearest crossing of any of the polylines. */
function rayToPolylines(p: P2, direction: P2, polylines: readonly (readonly P2[])[]): number {
  let best = Infinity;
  for (const line of polylines) {
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1]!, line[i]!];
      const e: P2 = [b[0] - a[0], b[1] - a[1]];
      const den = direction[0] * e[1] - direction[1] * e[0];
      if (Math.abs(den) < 1e-12) continue;
      const w: P2 = [a[0] - p[0], a[1] - p[1]];
      const t = (w[0] * e[1] - w[1] * e[0]) / den;
      const s = (w[0] * direction[1] - w[1] * direction[0]) / den;
      if (t > 1e-9 && s >= -1e-9 && s <= 1 + 1e-9) best = Math.min(best, t);
    }
  }
  if (!Number.isFinite(best)) throw new ImportError(`No outside surface across the wall from (${fmt(p[0])}, ${fmt(p[1])}): the wall has no thickness to read`);
  return best;
}

// ─── the vessel's inside and outside, as recognised ───────────────────────────────────────────

interface Profiles {
  /** Upward, pole to pole: the cavity on the left. Each point tagged with the part it lies on. */
  readonly inside: readonly { at: P2; part: number }[];
  readonly outside: readonly { at: P2; part: number }[];
}

/** The inside and outside meridians of the recognised parts — not of the file's faces, so a hole does not break them. */
function profilesOf(parts: readonly RunPart[]): Profiles {
  const inside: { at: P2; part: number }[] = [];
  const outside: { at: P2; part: number }[] = [];
  for (const [index, part] of parts.entries()) {
    const g = part.geometry!;
    if (g.kind === 'head') {
      const curve = g.facing > 0 ? g.inside : [...g.inside].reverse();
      const flange = part.dimensions.straight_flange_length ?? 0;
      const lift = (p: P2): P2 => [p[0], g.tangent + g.facing * p[1]];
      const offset = (p: { at: P2; normal: P2 }): P2 => lift([p.at[0] + g.thickness * p.normal[0], p.at[1] + g.thickness * p.normal[1]]);
      if (g.facing > 0 && flange > 0) {
        inside.push({ at: [g.radius, g.tangent - flange], part: index });
        outside.push({ at: [g.radius + g.thickness, g.tangent - flange], part: index });
      }
      for (const p of curve) {
        inside.push({ at: lift(p.at), part: index });
        outside.push({ at: offset(p), part: index });
      }
      if (g.facing < 0 && flange > 0) {
        inside.push({ at: [g.radius, g.tangent + flange], part: index });
        outside.push({ at: [g.radius + g.thickness, g.tangent + flange], part: index });
      }
    } else if (g.kind === 'cylinder') {
      for (const z of part.z) {
        inside.push({ at: [g.radius, z], part: index });
        outside.push({ at: [g.radius + g.thickness, z], part: index });
      }
    } else {
      const slope = Math.atan2(g.r1 - g.r0, part.z[1] - part.z[0]);
      // Square to the cone, outward: (cos, −sin) of its slope from the axis.
      const n: P2 = [Math.cos(slope), -Math.sin(slope)];
      for (const [r, z] of [
        [g.r0, part.z[0]],
        [g.r1, part.z[1]],
      ] as const) {
        inside.push({ at: [r, z], part: index });
        outside.push({ at: [r + g.thickness * n[0], z + g.thickness * n[1]], part: index });
      }
    }
  }
  return { inside, outside };
}

/** Signed distance from the profile: positive on the right of it, which is outside the vessel. */
function sideOf(profile: readonly { at: P2 }[], p: P2): { distance: number; segment: number } {
  let best = { distance: Infinity, signed: 0, segment: 0 };
  for (let i = 1; i < profile.length; i++) {
    const [a, b] = [profile[i - 1]!.at, profile[i]!.at];
    const e: P2 = [b[0] - a[0], b[1] - a[1]];
    const l2 = e[0] * e[0] + e[1] * e[1];
    if (l2 === 0) continue;
    const s = Math.max(0, Math.min(1, ((p[0] - a[0]) * e[0] + (p[1] - a[1]) * e[1]) / l2));
    const q: P2 = [a[0] + s * e[0], a[1] + s * e[1]];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best.distance) {
      const crossz = e[0] * (p[1] - a[1]) - e[1] * (p[0] - a[0]);
      best = { distance: d, signed: crossz > 0 ? -d : d, segment: i };
    }
  }
  return { distance: best.signed, segment: best.segment };
}

// ─── 4. nozzles ───────────────────────────────────────────────────────────────────────────────

interface Neck {
  /** A point on the neck's axis, and its direction, both in the vessel's frame; outward. */
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly faces: readonly { readonly radius: number; readonly facing: 1 | -1; readonly t: readonly [number, number] }[];
  readonly solids: number[];
}

function necksOf(
  others: readonly Sampled[],
  walls: readonly Wall[],
  run: readonly Link[],
  zLow: number,
  zHigh: number,
  into: Into,
  tol: number
): Neck[] {
  const { local, turn } = into;
  const inRun = new Set(run.flatMap((l) => l.walls));
  const necks: { origin: Vec3; direction: Vec3; members: Sampled[] }[] = [];
  // Cylinders about another axis.
  for (const s of others) {
    if (s.face.surface !== 'cylinder' || !s.face.axis) continue;
    const origin = local(s.face.axis.origin);
    const direction = unit(turn(s.face.axis.axis));
    const neck = necks.find((n) => Math.abs(dot(n.direction, direction)) > 1 - 1e-9 && offLine(origin, n.origin, n.direction) < 10 * tol);
    if (neck) neck.members.push(s);
    else necks.push({ origin, direction, members: [s] });
  }
  // On the vessel's own axis, beyond a pole: one neck per end.
  for (const end of [-1, 1] as const) {
    const members = walls
      .filter((w) => !inRun.has(w) && w.sampled.face.surface === 'cylinder' && w.turn >= WHOLE_TURN)
      .filter((w) => {
        const z = (w.meridian[0]![1] + w.meridian.at(-1)![1]) / 2;
        return end > 0 ? z > zHigh : z < zLow;
      })
      .flatMap((w) => w.members);
    if (members.length > 0) necks.push({ origin: [0, 0, 0], direction: [0, 0, end], members });
  }
  return necks.map(({ origin, direction, members }) => ({
    origin,
    direction,
    solids: [...new Set(members.map((m) => m.solid))],
    faces: members.map((m) => {
      const points = m.points.flat().map(local);
      const ts = points.map((p) => dot(sub(p, origin), direction));
      const p = points[Math.floor(points.length / 2)]!;
      const n = turn(m.normals.flat()[Math.floor(points.length / 2)]!);
      const foot = add(origin, scale(direction, dot(sub(p, origin), direction)));
      const radial = sub(p, foot);
      return {
        radius: length(radial),
        facing: (dot(n, radial) > 0 ? 1 : -1) as 1 | -1,
        t: [Math.min(...ts), Math.max(...ts)] as const,
      };
    }),
  }));
}

function nozzleOf(
  neck: Neck,
  parts: readonly RunPart[],
  profiles: Profiles,
  walls: readonly Wall[],
  tol: number
):
  | { component: ComponentDefinition; placement: Placement; key: [number, number]; evidence: string }
  | { what: string; why: string }
  | { noBore: true } {
  const at = `a neck about an axis through (${neck.origin.map(fmt).join(', ')})`;
  // One cylinder however many faces it was cut into: a neck through a fused wall is two, inside
  // and outside, and its length is theirs together.
  const faces: { radius: number; facing: 1 | -1; t: [number, number] }[] = [];
  for (const f of neck.faces) {
    const same = faces.find((g) => g.facing === f.facing && Math.abs(g.radius - f.radius) < tol);
    if (same) same.t = [Math.min(same.t[0], f.t[0]), Math.max(same.t[1], f.t[1])];
    else faces.push({ radius: f.radius, facing: f.facing, t: [f.t[0], f.t[1]] });
  }
  const bores = faces.filter((f) => f.facing < 0).sort((a, b) => a.radius - b.radius);
  const bore = bores[0];
  // Solid all through: not a nozzle at all, and said as the fitting it belongs to.
  if (!bore) return { noBore: true };
  const neckOutside = faces.filter((f) => f.facing > 0 && f.radius > bore.radius + tol).sort((a, b) => a.radius - b.radius)[0];
  if (!neckOutside) return { what: at, why: `nothing outside its Ø${fmt(2 * bore.radius)} bore: it has no wall` };

  // Outward: the end of the neck furthest outside the vessel.
  let direction = neck.direction;
  const pointAt = (t: number): Vec3 => add(neck.origin, scale(direction, t));
  const rz = (p: Vec3): P2 => [Math.hypot(p[0], p[1]), p[2]];
  const [low, high] = neckOutside.t.map((t) => sideOf(profiles.outside, rz(pointAt(t))).distance);
  // Measured from then on along the outward direction: the far end at tOut.
  let tOut = neckOutside.t[1];
  if (high! < low!) {
    direction = scale(direction, -1);
    tOut = -neckOutside.t[0];
  }
  const origin = neck.origin;
  const along = (t: number): P2 => rz(add(origin, scale(direction, t)));

  // Where the axis crosses the outside surface, and the inside one: from the far end inward.
  const crossing = (profile: readonly { at: P2; part: number }[]) => {
    const f = (t: number) => sideOf(profile, along(t)).distance;
    const span = Math.max(Math.abs(tOut), 1) * 4 + 1e4;
    let hi = tOut;
    let lo = hi;
    const step = Math.max(1, (hi + span) / 4000);
    while (lo > -span && f(lo) > 0) lo -= step;
    if (f(lo) > 0) return null;
    for (let k = 0; k < 80; k++) {
      const mid = (lo + hi) / 2;
      if (f(mid) > 0) hi = mid;
      else lo = mid;
    }
    const t = (lo + hi) / 2;
    return { t, at: along(t), part: profile[sideOf(profile, along(t)).segment]!.part };
  };
  const out = crossing(profiles.outside);
  const inn = crossing(profiles.inside);
  if (!out || !inn) return { what: at, why: 'its axis never crosses the vessel\'s wall' };
  const host = parts[out.part]!;
  const g = host.geometry!;
  const p = add(origin, scale(direction, out.t));
  const axial = direction[2];
  // From the vessel's axis to the neck's: the common perpendicular, or the gap between parallels.
  const skew = cross(direction, [0, 0, 1]);
  const radialDistance = length(skew) < 1e-9 ? Math.hypot(origin[0], origin[1]) : Math.abs(dot(origin, skew)) / length(skew);
  const coplanar = radialDistance < 10 * tol;
  const azimuthDeg = (v: Vec3) => (Math.hypot(v[0], v[1]) > tol ? azimuthOf(Math.atan2(v[1], v[0]) * DEG) : 0);

  const dimensions: Record<string, number> = {
    nozzle_inside_diameter: round(2 * bore.radius),
    nozzle_thickness: round(neckOutside.radius - bore.radius),
    nozzle_outward_projection: round(tOut - out.t),
  };
  // A bore reaching further in than the inside surface does anywhere round it projects inward.
  const sag = (() => {
    let deepest = inn.t;
    const e1 = unit(cross(direction, Math.abs(direction[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    const e2 = cross(direction, e1);
    for (let k = 0; k < 24; k++) {
      const angle = (k / 24) * 2 * Math.PI;
      const offset = add(scale(e1, bore.radius * Math.cos(angle)), scale(e2, bore.radius * Math.sin(angle)));
      const f = (t: number) => sideOf(profiles.inside, rz(add(add(origin, offset), scale(direction, t)))).distance;
      let lo = inn.t - 4 * bore.radius - 1;
      let hi = out.t;
      if (f(lo) > 0 || f(hi) < 0) continue;
      for (let it = 0; it < 60; it++) {
        const mid = (lo + hi) / 2;
        if (f(mid) > 0) hi = mid;
        else lo = mid;
      }
      deepest = Math.min(deepest, lo);
    }
    return deepest;
  })();
  const tBoreIn = direction === neck.direction ? Math.min(bore.t[0], bore.t[1]) : -Math.max(bore.t[0], bore.t[1]);
  if (tBoreIn < sag - 0.5) dimensions.nozzle_inward_projection = round(inn.t - tBoreIn);

  // A pad: a short cylinder about the neck's axis, wider than the neck, at the vessel's outside.
  const pad = faces
    .filter((f) => f.facing > 0 && f.radius > neckOutside.radius + tol && f.t[1] - f.t[0] < 0.5 * (neckOutside.t[1] - neckOutside.t[0]))
    .sort((a, b) => a.radius - b.radius)[0];
  let padText = '';
  if (pad && g.kind === 'cylinder') {
    const ro = g.radius + g.thickness;
    // The pad's outside: a face of revolution about the vessel's axis, outside its wall, short of a turn.
    const padOutside = walls
      .filter((w) => w.facing > 0 && w.turn < WHOLE_TURN)
      .map((w) => ({ w, r: (w.meridian[0]![0] + w.meridian.at(-1)![0]) / 2 }))
      .filter(({ w, r }) => r > ro + tol && Math.abs(w.meridian[0]![0] - w.meridian.at(-1)![0]) < tol && Math.min(w.meridian[0]![1], w.meridian.at(-1)![1]) <= out.at[1] + tol && Math.max(w.meridian[0]![1], w.meridian.at(-1)![1]) >= out.at[1] - tol)
      .sort((a, b) => a.r - b.r)[0];
    if (padOutside) {
      dimensions.pad_width = round(pad.radius - neckOutside.radius);
      dimensions.pad_thickness = round(padOutside.r - ro);
      padText = `, pad Ø${fmt(2 * pad.radius)} × ${fmt(padOutside.r - ro)}`;
    }
  }
  const neckText = `bore Ø${fmt(2 * bore.radius)}, neck Ø${fmt(2 * neckOutside.radius)}, ${fmt(tOut - out.t)} out${padText}`;
  const key: [number, number] = [out.part, out.at[1]];
  const localOffset = (z: number) => (host.reversed ? host.z[1] - z : z - host.z[0]);

  if (g.kind === 'head') {
    if (Math.abs(Math.abs(axial) - 1) < 1e-6) {
      const foot = sub(origin, scale(direction, dot(origin, direction)));
      return {
        component: nozzleComponent('radial_nozzle', host, dimensions),
        placement: { anchor: 'head_crown', axialOffset: round(Math.hypot(foot[0], foot[1])), azimuth: azimuthDeg(foot) },
        key,
        evidence: `parallel to the axis through ${host.id}, ${fmt(Math.hypot(foot[0], foot[1]))} from it; ${neckText}`,
      };
    }
    // Normal to the head where it crosses the inside: in a plane through the axis, along the normal there.
    const normal = normalOnHead(g, inn.at);
    const radial = unit([direction[0], direction[1], 0]);
    const n3: Vec3 = [normal[0] * radial[0], normal[0] * radial[1], normal[1]];
    if (coplanar && dot(n3, direction) > 1 - 1e-5) {
      return {
        component: nozzleComponent('radial_nozzle', host, dimensions),
        placement: { anchor: 'head_normal', axialOffset: round(inn.at[0]), azimuth: azimuthDeg(direction) },
        key,
        evidence: `normal to ${host.id} where it crosses its inside ${fmt(inn.at[0])} from the axis; ${neckText}`,
      };
    }
    return { what: at, why: `it leans to ${host.id} at an angle that is neither parallel to the vessel's axis nor normal to the head` };
  }

  const offset = round(localOffset(out.at[1]));
  if (g.kind === 'cylinder') {
    if (Math.abs(axial) < 1e-6) {
      const phi = azimuthDeg(direction);
      if (radialDistance < 10 * tol) {
        return {
          component: nozzleComponent('radial_nozzle', host, dimensions),
          placement: { anchor: 'shell_side', axialOffset: offset, azimuth: phi },
          key,
          evidence: `radial to ${host.id}, ${fmt(offset)} up it at ${fmt(phi)}°; ${neckText}`,
        };
      }
      const acrossDir: Vec3 = [-Math.sin(phi / DEG), Math.cos(phi / DEG), 0];
      const signed = dot(origin, acrossDir);
      return {
        component: nozzleComponent('hillside_nozzle', host, { ...dimensions, nozzle_offset: round(signed) }),
        placement: { anchor: 'shell_side', axialOffset: offset, azimuth: phi },
        key,
        evidence: `square to the axis of ${host.id} but ${fmt(signed)} off it, ${fmt(offset)} up at ${fmt(phi)}°; ${neckText}`,
      };
    }
    if (coplanar) {
      const theta = Math.acos(Math.max(-1, Math.min(1, axial))) * DEG;
      const phi = azimuthDeg(direction);
      return {
        component: nozzleComponent('angled_nozzle', host, { ...dimensions, nozzle_angle: round(theta) }),
        placement: { anchor: 'shell_side', axialOffset: offset, azimuth: phi },
        key,
        evidence: `leaning ${fmt(theta)}° to the axis of ${host.id}, ${fmt(offset)} up it at ${fmt(phi)}°; ${neckText}`,
      };
    }
    return { what: at, why: `it meets ${host.id} neither square to its axis nor in a plane through it` };
  }

  // A cone.
  const slope = Math.atan2(g.r1 - g.r0, host.z[1] - host.z[0]);
  const phiOf = (v: Vec3) => azimuthDeg(v);
  if (Math.abs(Math.abs(axial) - 1) < 1e-6) {
    const phi = phiOf(p);
    return {
      component: nozzleComponent('axial_nozzle', host, dimensions),
      placement: { anchor: 'shell_side', axialOffset: offset, azimuth: phi },
      key,
      evidence: `parallel to the axis through cone ${host.id}, ${fmt(offset)} along it at ${fmt(phi)}°; ${neckText}`,
    };
  }
  if (coplanar && Math.abs(axial) < 1e-6) {
    const phi = phiOf(direction);
    return {
      component: nozzleComponent('perpendicular_nozzle', host, dimensions),
      placement: { anchor: 'shell_side', axialOffset: offset, azimuth: phi },
      key,
      evidence: `square to the axis through cone ${host.id}, ${fmt(offset)} along it at ${fmt(phi)}°; ${neckText}`,
    };
  }
  const coneNormalZ = -Math.sin(slope);
  if (coplanar && Math.abs(axial - coneNormalZ) < 1e-5) {
    const phi = phiOf(direction);
    return {
      component: nozzleComponent('radial_nozzle', host, dimensions),
      placement: { anchor: 'shell_side', axialOffset: offset, azimuth: phi },
      key,
      evidence: `normal to cone ${host.id}, ${fmt(offset)} along it at ${fmt(phi)}°; ${neckText}`,
    };
  }
  return { what: at, why: `it meets cone ${host.id} neither normal to it, nor square or parallel to the axis` };
}

function nozzleComponent(kind: string, host: RunPart, dimensions: Record<string, number>): ComponentDefinition {
  return { id: '', name: '', kind, position: 0, hostId: host.id!, dimensions };
}

/** The head's outward normal, in (r, z), at the point of its inside nearest p. */
function normalOnHead(g: Extract<PartGeometry, { kind: 'head' }>, p: P2): P2 {
  let best = g.inside[0]!;
  let distance = Infinity;
  for (const q of g.inside) {
    const at: P2 = [q.at[0], g.tangent + g.facing * q.at[1]];
    const d = Math.hypot(at[0] - p[0], at[1] - p[1]);
    if (d < distance) {
      distance = d;
      best = q;
    }
  }
  return [best.normal[0], g.facing * best.normal[1]];
}

// ─── 5. what stands on the vessel without passing through it ─────────────────────────────────

/** Every point sampled off a solid, curved faces and plane ones, in the vessel's frame; once each. */
function solidPoints(
  kernel: GeometryKernel,
  solids: readonly Solid[],
  sampled: readonly Sampled[],
  planes: readonly { solid: number; face: FaceGeometry }[],
  local: (p: Vec3) => Vec3
): (solid: number) => Vec3[] {
  const cache = new Map<number, Vec3[]>();
  return (solid) => {
    let points = cache.get(solid);
    if (!points) {
      points = sampled.filter((s) => s.solid === solid).flatMap((s) => s.points.flat().map(local));
      for (const p of planes) {
        if (p.solid !== solid) continue;
        const grid = kernel.surfaceGrid(solids[solid]!, p.face.id, 3, 3);
        if (grid) points.push(...grid.points.flat().map(local));
      }
      cache.set(solid, points);
    }
    return points;
  };
}

/** The solids in groups that touch, box to box within `gap`: plates welded into one support. */
function touching(ids: readonly number[], pointsOf: (solid: number) => Vec3[], gap: number): number[][] {
  const boxes = ids.map((id) => {
    const points = pointsOf(id);
    return [0, 1, 2].map((k) => [Math.min(...points.map((p) => p[k]!)), Math.max(...points.map((p) => p[k]!))] as const);
  });
  const parent = ids.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      if (boxes[i]!.every(([lo, hi], k) => lo <= boxes[j]![k]![1] + gap && boxes[j]![k]![0] <= hi + gap)) parent[root(i)] = root(j);
    }
  }
  const groups = new Map<number, number[]>();
  ids.forEach((id, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), id]));
  return [...groups.values()].map((g) => g.sort((a, b) => a - b)).sort((a, b) => a[0]! - b[0]!);
}

/** Where a set of points lies, in the vessel's frame, in words. */
function boxOf(points: readonly Vec3[]): string {
  const rs = points.map((p) => Math.hypot(p[0], p[1]));
  const zs = points.map((p) => p[2]);
  return `between ${fmt(Math.min(...zs))} and ${fmt(Math.max(...zs))} along the axis, ${fmt(Math.min(...rs))} to ${fmt(Math.max(...rs))} from it`;
}

/** Plane values within `eps` of each other as one level: the faces of one plate on one plane. */
function levels(values: readonly number[], eps: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[][] = [];
  for (const v of sorted) {
    const last = out.at(-1);
    if (last && v - last.at(-1)! < eps) last.push(v);
    else out.push([v]);
  }
  return out.map((l) => l.reduce((a, b) => a + b, 0) / l.length);
}

/**
 * A lug — two gussets on a base plate, bearing on a course's outside — read from the planes it
 * is made of, whether the file gives it as three plates or as one welded solid: the gussets'
 * sides are four planes facing round the vessel, the base plate's underside, the gussets' feet
 * and their tops three planes facing along it. What bears on no course is not a lug, and is
 * left to be reported as an unread solid.
 */
function lugOf(
  group: readonly number[],
  kernel: GeometryKernel,
  solids: readonly Solid[],
  sampled: readonly Sampled[],
  planes: readonly { solid: number; face: FaceGeometry }[],
  parts: readonly RunPart[],
  into: Into,
  tol: number
): { component: ComponentDefinition; placement: Placement; key: [number, number, number]; evidence: string } | { what: string; why: string } | null {
  // The faces it bears on the vessel with: patches of a course's outside, facing the axis.
  const contacts: { wall: Wall; host: number }[] = [];
  for (const s of sampled) {
    if (!group.includes(s.solid)) continue;
    const wall = asWall(s, into, tol);
    if (!wall || wall.facing > 0 || wall.turn >= WHOLE_TURN) continue;
    const [a, b] = [wall.meridian[0]!, wall.meridian.at(-1)!];
    if (Math.abs(a[0] - b[0]) > tol) continue;
    const host = parts.findIndex((p) => {
      const g = p.geometry;
      return (
        g?.kind === 'cylinder' &&
        Math.abs(g.radius + g.thickness - a[0]) < 10 * tol &&
        Math.min(a[1], b[1]) >= p.z[0] - 10 * tol &&
        Math.max(a[1], b[1]) <= p.z[1] + 10 * tol
      );
    });
    if (host >= 0) contacts.push({ wall, host });
  }
  if (contacts.length === 0) return null;
  const solidsText = `solid${group.length > 1 ? 's' : ''} ${group.map((s) => s + 1).join(', ')}`;
  const hosts = [...new Set(contacts.map((c) => c.host))];
  if (hosts.length > 1) {
    return { what: `a support (${solidsText})`, why: `it bears on ${hosts.map((h) => parts[h]!.id).join(' and ')} at once: a lug is read on one course` };
  }
  const host = parts[hosts[0]!]!;
  const g = host.geometry as Extract<PartGeometry, { kind: 'cylinder' }>;
  const outside = g.radius + g.thickness;
  const what = `a support on ${host.id} (${solidsText})`;

  const plates: { points: Vec3[]; normal: Vec3 }[] = [];
  for (const p of planes) {
    if (!group.includes(p.solid)) continue;
    const grid = kernel.surfaceGrid(solids[p.solid]!, p.face.id, 3, 3);
    if (grid) plates.push({ points: grid.points.flat().map(into.local), normal: into.turn(grid.normals[1]![1]!) });
  }
  const contactPoints = contacts.flatMap((c) => c.wall.members.flatMap((m) => m.points.flat().map(into.local)));
  const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  let phi = Math.atan2(mean(contactPoints.map((p) => p[1])), mean(contactPoints.map((p) => p[0])));
  const eps = 10 * tol;
  const planesAt = (angle: number) => {
    const u: Vec3 = [Math.cos(angle), Math.sin(angle), 0];
    const w: Vec3 = [-Math.sin(angle), Math.cos(angle), 0];
    const sides: { at: number; r: number }[] = [];
    const along: number[] = [];
    let other = 0;
    for (const plate of plates) {
      if (Math.abs(dot(plate.normal, w)) > 0.999) {
        sides.push({ at: mean(plate.points.map((p) => dot(p, w))), r: mean(plate.points.map((p) => dot(p, u))) });
      } else if (Math.abs(plate.normal[2]) > 0.999) along.push(mean(plate.points.map((p) => p[2])));
      else if (Math.abs(dot(plate.normal, u)) <= 0.999) other++;
    }
    return { u, ws: levels(sides.map((x) => x.at), eps), r: mean(sides.map((x) => x.r)), zs: levels(along, eps), other };
  };
  // Centred on its own middle plane: the contact's mean is, for a lug square to the course.
  let read = planesAt(phi);
  if (read.ws.length === 4) {
    phi += (read.ws[0]! + read.ws[3]!) / 2 / read.r;
    read = planesAt(phi);
  }
  if (read.other > 0) return { what, why: 'a plate of it faces neither along the vessel, round it nor out from it: a lug of square plates is read, nothing else' };
  if (read.ws.length !== 4) {
    return { what, why: `its sides face round the vessel on ${read.ws.length} planes, where a lug's two gussets have four` };
  }
  if (read.zs.length !== 3) {
    return { what, why: `it faces along the vessel on ${read.zs.length} planes, where a lug's base plate and gussets have three: the plate's underside, the gussets' feet and their tops` };
  }
  const [w1, w2, w3, w4] = read.ws as [number, number, number, number];
  const [z0, z1, z2] = read.zs as [number, number, number];
  if (Math.abs((w1 + w4) / 2) > eps) return { what, why: 'its gussets do not stand either side of one plane through the vessel\'s axis' };
  const thickness = w2 - w1;
  if (Math.abs(w4 - w3 - thickness) > eps) return { what, why: `its gussets are ${fmt(thickness)} and ${fmt(w4 - w3)} thick: a lug's two are alike` };
  if (!(z1 - z0 < z2 - z1)) return { what, why: 'its thin plate is above its gussets: a lug stands its gussets on its base plate' };
  const spacing = (w3 + w4 - w1 - w2) / 2;
  const height = z2 - z1;
  const base = z1 - z0;
  // Out to the gussets' far ends, from the course's outside.
  const projection = Math.max(...plates.flatMap((p) => p.points.map((q) => dot(q, read.u)))) - outside;
  const middle = (z1 + z2) / 2;
  const azimuth = azimuthOf(phi * DEG);
  const offset = round(middle - host.z[0]);
  return {
    component: {
      id: '',
      name: '',
      kind: 'lug_support',
      position: 0,
      hostId: host.id!,
      dimensions: {
        support_lug_height: round(height),
        support_lug_projection: round(projection),
        support_lug_gusset_spacing: round(spacing),
        support_lug_gusset_thickness: round(thickness),
        support_lug_base_plate_thickness: round(base),
      },
    },
    placement: { anchor: 'shell_side', axialOffset: offset, azimuth },
    key: [parts.indexOf(host), middle, azimuth],
    evidence:
      `two gussets ${fmt(thickness)} thick ${fmt(spacing)} apart, ${fmt(height)} tall, ${fmt(projection)} out from ${host.id}, ` +
      `on a base plate ${fmt(base)} thick; ${fmt(offset)} up it at ${fmt(azimuth)}°`,
  };
}

const MEASURED: readonly { symbol: string; words: string }[] = [
  { symbol: 'support_to_discontinuity', words: 'to the nearest discontinuity' },
  { symbol: 'saddle_distance', words: 'to the nearer tangent line' },
];

/**
 * The distances a support's rule needs and a file cannot state — §4.15.5.5's from a lug to the
 * nearest discontinuity, §4.15.3's from a saddle to the tangent line — measured off the vessel
 * read, exactly as the layout measures them for a vessel drawn in the modeller. Only where a
 * support was read: the rest of the definition is returned as it was.
 */
export function measuredInto(recognition: Recognition, builder: AssemblyBuilder): Recognition {
  const { definition } = recognition;
  if (!definition.components.some((c) => c.kind === 'lug_support' || c.kind === 'saddle_support')) return recognition;
  const model = builder.build(definition);
  const { ports, joints } = derivePorts(definition, model);
  const { measured } = deriveZones(definition, model, ports, joints);
  const said = new Map<string, string>();
  const components = definition.components.map((c) => {
    const found: Record<string, number> = {};
    const words: string[] = [];
    for (const { symbol, words: text } of MEASURED) {
      const value = measured[c.id]?.[symbol]?.value;
      if (value === undefined || c.dimensions[symbol] !== undefined) continue;
      found[symbol] = round(value);
      words.push(`${fmt(value)} ${text}`);
    }
    if (words.length === 0) return c;
    said.set(c.id, words.join(', '));
    return { ...c, dimensions: { ...c.dimensions, ...found } };
  });
  return {
    ...recognition,
    definition: { ...definition, components },
    read: recognition.read.map((r) => (said.has(r.id) ? { ...r, evidence: `${r.evidence}; ${said.get(r.id)}, measured off the vessel read` } : r)),
  };
}

function boundsOfSolid(sampled: readonly Sampled[], solid: number, local: (p: Vec3) => Vec3): string | null {
  const points = sampled.filter((s) => s.solid === solid).flatMap((s) => s.points.flat().map(local));
  if (points.length === 0) return null;
  const rs = points.map((p) => Math.hypot(p[0], p[1]));
  const zs = points.map((p) => p[2]);
  return `between ${fmt(Math.min(...zs))} and ${fmt(Math.max(...zs))} along the axis, ${fmt(Math.min(...rs))} to ${fmt(Math.max(...rs))} from it`;
}

const fmt = (x: number) => String(round(x));

/** A vessel read from a STEP file's text. */
export function importVessel(kernel: GeometryKernel, step: string): Recognition {
  return recogniseVessel(kernel, kernel.importStep(step));
}
