// Zones of influence: where the wall stops being a plain membrane, and how close those places are.
//
// Every discontinuity — a change of slope, curvature or thickness, an opening, an attachment —
// disturbs the wall over a length of the order of √(R·t), its own attenuation length. Two of them
// interact when those lengths overlap, and that is what decides whether a skirt on a knuckle, a
// saddle near a head, a nozzle in a knuckle or two adjacent nozzles can be judged one at a time.
//
// The kernel judges nothing here. It states where each discontinuity is, its √(R·t), and the
// distance between every pair measured along the vessel's surface; the multiple of √(R·t) a
// clause applies is the clause's — §5.2.2.2.b uses 1.0 and 2.5, §4.15.5.5 1.8·√(D·t) — so the
// overlap flag states the one factor it uses rather than hiding it. Distances a rule reads are
// measured too, under their symbols, and set beside what the designer stated: a layout and a
// dimension that disagree are two models of one vessel, which is reported, never resolved.
import { Kind, Sym, type AssemblyDefinition } from '../definition.ts';
import { runOrder, toAssembly, type AssemblyModel, type BuiltPart } from '../assembly/buildAssembly.ts';
import type { Point2, Vec3 } from '../kernel/GeometryKernel.ts';
import type { Joint, Port } from './ports.ts';
import { KERNEL_AXISYMMETRY, type AxisymmetryDeclaration } from './section.ts';

/**
 * The multiple of √(R·t) the overlap flag uses: two discontinuities overlap when they are closer
 * than 2.5·√(R·t), √(R·t) taken as the mean of the two facing walls' — §5.2.2.2.b.2's separation.
 */
export const ZONE_FACTOR = 2.5;

/**
 * `weld_seam` is not a discontinuity of the membrane solution and takes part in no overlap: it
 * is there because §4.15.5.5 measures a support's distance to the nearer of a discontinuity and
 * a Category A or B seam, and the circumferential seams are known from the run.
 */
export type DiscontinuityKind = 'junction' | 'tangent_line' | 'knuckle' | 'opening' | 'attachment' | 'weld_seam';

export interface Discontinuity {
  /** `<componentId>:<key>` — stable for the same assembly. */
  readonly id: string;
  readonly kind: DiscontinuityKind;
  /** The part whose wall carries it: the host of an opening or an attachment, the lower part of a junction. */
  readonly componentId: string;
  /** Every part it involves: both sides of a junction, a host and what is mounted on it. */
  readonly componentIds: readonly string[];
  readonly location: Vec3;
  /**
   * What changes there: `slope`, `curvature` or `thickness` for a junction or a tangent line;
   * `opening` or `attachment` otherwise.
   */
  readonly causes: readonly string[];
  /**
   * Its footprint along the vessel's mid-surface meridian, in millimetres from the bottom of the
   * run — a point for a circle, a span for an opening or a patch.
   */
  readonly meridional: readonly [number, number];
  /** Round the vessel: the azimuth of its centre and its half-width on the surface; null all round. */
  readonly circumferential: { readonly azimuth: number; readonly halfWidth: number } | null;
  /**
   * √(R·t) on the side towards the bottom of the run and on the side towards the top, R being the
   * mid-surface's circumferential radius and t the wall's thickness there.
   */
  readonly sqrtRt: { readonly below: number; readonly above: number };
  /**
   * For a weld seam, its joint category: A where it joins a hemispherical head to its shell, B
   * for every other circumferential butt weld.
   */
  readonly category?: 'A' | 'B';
  /**
   * Set on a discontinuity of a wall that leaves the run's meridian at a branch: a skirt's seam
   * on a transition ring's outer leg. `meridional` is then where the branch leaves the run, and
   * `length` how far down the branch the discontinuity stands — distances to it go through the
   * branch point.
   */
  readonly branch?: { readonly id: string; readonly length: number };
  /**
   * For a discontinuity all round the axis: where it crosses the wall, on the inside surface and
   * on the outside, in the half-plane of azimuth 0, in the assembly's frame. An elevation alone
   * says where to SIZE a mesh; the trace says where a block must END — an inclined seam on a
   * knuckle is not a plane at one z.
   */
  readonly trace?: { readonly inside: Vec3; readonly outside: Vec3 };
}

/**
 * A discontinuity's trace across the wall, from the two landmark circles a part names it by. When
 * the outside circle is not an edge of the part (a tangent line buried in a forging), it is the
 * inside one offset radially by the wall.
 */
function traceOf(
  part: BuiltPart,
  insideKey: string,
  outsideKey: string,
  thickness?: number
): { trace?: Discontinuity['trace'] } {
  const inside = part.landmarks.find((l) => l.key === insideKey);
  if (!inside) return {};
  const outside = part.landmarks.find((l) => l.key === outsideKey);
  const outer: [number, number] | undefined = outside
    ? [outside.diameter / 2, outside.z]
    : thickness !== undefined
      ? [inside.diameter / 2 + thickness, inside.z]
      : undefined;
  if (!outer) return {};
  return {
    trace: {
      inside: toAssembly([inside.diameter / 2, 0, inside.z], part.transform),
      outside: toAssembly([outer[0], 0, outer[1]], part.transform),
    },
  };
}

export interface Proximity {
  readonly between: readonly [string, string];
  /** Edge to edge, along the vessel's surface; zero where their footprints touch or overlap. */
  readonly distance: number;
  /** How it was measured: within one course, or across the run. */
  readonly basis: string;
  /** ZONE_FACTOR times the mean √(R·t) of the facing walls: the separation they are judged against. */
  readonly threshold: number;
  /** Whether their zones overlap: the distance is less than the threshold. */
  readonly overlap: boolean;
}

/** A distance a rule reads, measured off the layout rather than typed. */
export interface Measured {
  readonly value: number;
  /** `none` for a value that names something rather than measures it, such as a kind. */
  readonly unit: 'mm' | 'none';
  readonly basis: string;
  /** Whether a rule may read it in place of an unstated symbol; never in place of a stated one. */
  readonly fillable: boolean;
  /** The layout revision it was measured on, when the definition states one. */
  readonly layoutRevision: number | null;
}

/** A stated symbol the layout contradicts. */
export interface MeasurementIssue {
  readonly componentId: string;
  readonly symbol: string;
  readonly stated: number;
  readonly measured: number;
  readonly delta: number;
  readonly message: string;
}

export interface Zones {
  readonly zoneFactor: number;
  readonly discontinuities: readonly Discontinuity[];
  readonly proximities: readonly Proximity[];
  /** Keyed on component id, then on the symbol's wire name. */
  readonly measured: Readonly<Record<string, Readonly<Record<string, Measured>>>>;
  readonly issues: readonly MeasurementIssue[];
  /**
   * What every `sqrtRt` above assumes: one R per station, the circle's radius about the vessel
   * axis. Off the axis, R is a function of azimuth and these figures stop holding.
   */
  readonly influenceAssumption: AxisymmetryDeclaration;
}

const FORMED_HEADS: ReadonlySet<string> = new Set([
  Kind.HEMISPHERICAL_HEAD,
  Kind.TORISPHERICAL_HEAD,
  Kind.ELLIPSOIDAL_HEAD,
]);

/** Plates in the run a shell is welded to, which stiffen it as a head does. */
const STIFFENING_PLATES: ReadonlySet<string> = new Set([
  Kind.U_TUBE_TUBESHEET,
  Kind.FIXED_TUBESHEET,
  Kind.FLOATING_TUBESHEET_IMMERSED,
  Kind.FLOATING_TUBESHEET_EXTERNALLY_SEALED,
  Kind.FLOATING_TUBESHEET_INTERNALLY_SEALED,
  Kind.FLAT_HEAD,
  Kind.TANK_FLAT_BOTTOM,
  Kind.INTEGRAL_FLANGE,
  Kind.LOOSE_FLANGE,
]);

const mm = (value: number): string => `${Number(value.toPrecision(5))} mm`;

/** A polyline's cumulative lengths. */
function lengths(points: readonly Point2[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) {
    out.push(out[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  return out;
}

/** The length along a polyline to the point of it nearest `p`. */
function lengthTo(points: readonly Point2[], cumulative: readonly number[], p: Point2): number {
  let best = Infinity;
  let at = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1];
    const dx = points[i][0] - ax;
    const dz = points[i][1] - az;
    const span = dx * dx + dz * dz;
    const f = span > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - az) * dz) / span)) : 0;
    const d = Math.hypot(ax + f * dx - p[0], az + f * dz - p[1]);
    if (d < best) {
      best = d;
      at = cumulative[i - 1] + f * Math.sqrt(span);
    }
  }
  return at;
}

/**
 * The run's mid-surface meridian, laid end to end from the bottom: where each part's own
 * meridian starts and ends along it, read in the assembly's frame.
 */
class MeridianPath {
  private readonly spans = new Map<string, { start: number; end: number; part: BuiltPart; cumulative: number[] }>();

  constructor(definition: AssemblyDefinition, model: AssemblyModel) {
    const parts = new Map(model.parts.map((p) => [p.componentId, p]));
    let cursor = 0;
    for (const component of runOrder(definition.components)) {
      const part = parts.get(component.id);
      if (!part || part.status !== 'drawn' || !part.meridian || part.meridian.length < 2) continue;
      // Past a pipe bend the run has no one meridian: distances along it stop at the bend.
      if (part.transform.turn) break;
      const cumulative = lengths(part.meridian);
      const length = cumulative[cumulative.length - 1];
      this.spans.set(part.componentId, { start: cursor, end: cursor + length, part, cumulative });
      cursor += length;
    }
  }

  has(componentId: string): boolean {
    return this.spans.has(componentId);
  }

  /** Where a point of a part's own frame stands along the run's meridian. */
  at(componentId: string, point: Vec3): number | undefined {
    const span = this.spans.get(componentId);
    if (!span?.part.meridian) return undefined;
    const along = lengthTo(span.part.meridian, span.cumulative, [Math.hypot(point[0], point[1]), point[2]]);
    // A part turned over runs its meridian downwards.
    return span.part.transform.flipped ? span.end - along : span.start + along;
  }

  /** Where a part's lower or upper junction stands along it. */
  end(componentId: string, side: 'lower' | 'upper'): number | undefined {
    const span = this.spans.get(componentId);
    if (!span) return undefined;
    const atLower = span.part.transform.flipped ? span.end : span.start;
    const atUpper = span.part.transform.flipped ? span.start : span.end;
    return side === 'lower' ? atLower : atUpper;
  }
}

/** √(R·t) of a wall, R its circumferential mid-surface radius; a flat plate falls back on `fallback`. */
function sqrtRt(port: Pick<Port, 'surface' | 'thickness'>, fallback: number): number {
  const radius = port.surface.principalRadii[1] ?? fallback;
  return Math.sqrt(radius * port.thickness);
}

/** The run's expansion elements: bellows of §4.19 and §4.18.12's flanged-and-flued joint. */
const EXPANSION_ELEMENTS: ReadonlySet<string> = new Set<string>([
  Kind.U_SHAPED_BELLOWS_AS_FORMED, Kind.U_SHAPED_BELLOWS_ANNEALED, Kind.U_SHAPED_REINFORCED_BELLOWS_AS_FORMED,
  Kind.U_SHAPED_REINFORCED_BELLOWS_ANNEALED, Kind.TOROIDAL_BELLOWS, Kind.FLANGED_AND_FLUED_EXPANSION_JOINT,
]);

const azimuthOf = (p: Vec3): number => (Math.atan2(p[1], p[0]) * 180) / Math.PI;

/** Derives the discontinuities of a built assembly, how close they are, and what it measures. */
export function deriveZones(
  definition: AssemblyDefinition,
  model: AssemblyModel,
  ports: readonly Port[],
  joints: readonly Joint[]
): Zones {
  const path = new MeridianPath(definition, model);
  const parts = new Map(model.parts.map((p) => [p.componentId, p]));
  const components = new Map(definition.components.map((c) => [c.id, c]));
  const portsById = new Map(ports.map((p) => [p.id, p]));
  const discontinuities: Discontinuity[] = [];

  // ---------------------------------------------------------------- junctions of the run
  for (const joint of joints) {
    if (joint.sourceRule !== 'run adjacency') continue;
    const below = portsById.get(joint.ports[0]);
    const above = portsById.get(joint.ports[1]);
    if (!below || !above) continue;
    const causes: string[] = [];
    const meridians = below.meridian[0] * above.meridian[0] + below.meridian[1] * above.meridian[1] + below.meridian[2] * above.meridian[2];
    if (meridians > -0.9999) causes.push('slope');
    const [rb0, rb1] = below.surface.principalRadii;
    const [ra0, ra1] = above.surface.principalRadii;
    const sameRadius = (x: number | null, y: number | null) =>
      x === y || (x !== null && y !== null && Math.abs(x - y) <= 1e-6 * Math.max(x, y));
    if (below.surface.kind !== above.surface.kind || !sameRadius(rb0, ra0) || !sameRadius(rb1, ra1)) {
      causes.push('curvature');
    }
    if (Math.abs(below.thickness - above.thickness) > 1e-6) causes.push('thickness');
    // An expansion element ends in plain cylinders, so nothing differs at its welds: it is a
    // discontinuity for what it is, the stiffness of the run changing there.
    if ([below, above].some((p) => EXPANSION_ELEMENTS.has(parts.get(p.componentId)?.kind ?? ''))) {
      causes.push('flexible element');
    }
    const s = path.end(below.componentId, below.key === 'upper' ? 'upper' : 'lower');
    if (s === undefined) continue;
    const belowPart = parts.get(below.componentId);
    const trace = belowPart ? traceOf(belowPart, `${below.key}-inside`, `${below.key}-outside`) : {};

    // Every butt weld of the run is a circumferential seam, whatever the walls on either side do.
    if (joint.kind === 'butt_weld') {
      const hemispherical = [below, above].some((p) => parts.get(p.componentId)?.kind === Kind.HEMISPHERICAL_HEAD);
      discontinuities.push({
        id: `${below.componentId}:${below.key}:seam`,
        kind: 'weld_seam',
        componentId: below.componentId,
        componentIds: [below.componentId, above.componentId],
        location: below.location,
        causes: ['weld'],
        meridional: [s, s],
        circumferential: null,
        sqrtRt: { below: sqrtRt(below, below.meanRadius ?? 0), above: sqrtRt(above, above.meanRadius ?? 0) },
        category: hemispherical ? 'A' : 'B',
        ...trace,
      });
    }
    // Two equal courses butted together are a seam and nothing more: no discontinuity.
    if (causes.length === 0) continue;
    discontinuities.push({
      id: `${below.componentId}:${below.key}`,
      kind: 'junction',
      componentId: below.componentId,
      componentIds: [below.componentId, above.componentId],
      location: below.location,
      causes,
      meridional: [s, s],
      circumferential: null,
      sqrtRt: {
        below: sqrtRt(below, below.meanRadius ?? 0),
        above: sqrtRt(above, above.meanRadius ?? 0),
      },
      ...trace,
    });
  }

  // ---------------------------------------------------------------- inside a head
  for (const part of model.parts) {
    if (part.status !== 'drawn' || !FORMED_HEADS.has(part.kind) || !part.hostSurface || !path.has(part.componentId)) continue;
    const wall = part.hostSurface.wallAt(0);
    const t = wall.thickness;
    const circle = (key: string, kind: DiscontinuityKind, insideKey: string, outsideKey: string, causes: string[]) => {
      const inside = part.landmarks.find((l) => l.key === insideKey);
      const outside = part.landmarks.find((l) => l.key === outsideKey);
      if (!inside || !outside) return;
      const rho = (inside.diameter + outside.diameter) / 4;
      const z = (inside.z + outside.z) / 2;
      const s = path.at(part.componentId, [rho, 0, z]);
      if (s === undefined) return;
      // The circumferential radius just either side, in the part's own frame.
      const radiusOn = (r: number) => part.hostSurface!.wallAt(Math.max(0, Math.min(part.hostSurface!.offsetRange[1], r))).surface.principalRadii[1] ?? rho;
      const towardsCrown = Math.sqrt(radiusOn(rho * 0.995) * t);
      const towardsRim = Math.sqrt(Math.max(radiusOn(rho * 1.005), rho) * t);
      // Turned over, the crown side of the head lies below the circle.
      const flipped = part.transform.flipped;
      discontinuities.push({
        id: `${part.componentId}:${key}`,
        kind,
        componentId: part.componentId,
        componentIds: [part.componentId],
        location: toAssembly([0, 0, z], part.transform),
        causes,
        meridional: [s, s],
        circumferential: null,
        sqrtRt: { below: flipped ? towardsCrown : towardsRim, above: flipped ? towardsRim : towardsCrown },
        ...traceOf(part, insideKey, outsideKey),
      });
    };
    if ((part.tangentLine ?? 0) > 0) circle('tangent-line', 'tangent_line', 'tangent-inside', 'tangent-outside', ['curvature']);
    if (part.kind === Kind.TORISPHERICAL_HEAD) {
      circle('crown-knuckle', 'knuckle', 'crown-knuckle-inside', 'crown-knuckle-outside', ['curvature']);
    }
  }

  // ---------------------------------------------------------------- inside a toriconical course
  // §4.3.12's knuckle and flare: where each meets the cone, and where each meets its cylinder —
  // the part's own end, so that one sits on the weld.
  for (const part of model.parts) {
    if (part.status !== 'drawn' || part.kind !== Kind.CONICAL_SHELL || !part.hostSurface || !path.has(part.componentId)) continue;
    const t = part.hostSurface.course?.thickness ?? part.hostSurface.wallAt(0).thickness;
    const alpha = ((part.hostSurface.course?.halfApexAngle ?? 0) * Math.PI) / 180;
    for (const [key, tangentKey, endKey] of [
      ['knuckle', 'knuckle-cone', 'lower'],
      ['flare', 'flare-cone', 'upper'],
    ] as const) {
      const inside = part.landmarks.find((l) => l.key === `${tangentKey}-inside`);
      const outside = part.landmarks.find((l) => l.key === `${tangentKey}-outside`);
      if (!inside || !outside) continue;
      for (const [id, kind, a, b] of [
        [`${part.componentId}:${tangentKey}`, 'knuckle', inside, outside],
        [
          `${part.componentId}:${key}-cylinder`,
          'tangent_line',
          part.landmarks.find((l) => l.key === `${endKey}-inside`),
          part.landmarks.find((l) => l.key === `${endKey}-outside`),
        ],
      ] as const) {
        if (!a || !b) continue;
        const rho = (a.diameter + b.diameter) / 4;
        const z = (a.z + b.z) / 2;
        const s = path.at(part.componentId, [rho, 0, z]);
        if (s === undefined) continue;
        // Either side the circumferential radius is the cone's at that circle, r / cos α; the
        // cylinder's own r on the cylinder side.
        const coneSide = Math.sqrt((rho / Math.cos(alpha)) * t);
        const cylinderSide = Math.sqrt(rho * t);
        const onCylinder = kind === 'tangent_line';
        const lowSide = key === 'knuckle' ? (onCylinder ? cylinderSide : coneSide) : coneSide;
        const highSide = key === 'knuckle' ? coneSide : onCylinder ? cylinderSide : coneSide;
        const flipped = part.transform.flipped;
        discontinuities.push({
          id,
          kind,
          componentId: part.componentId,
          componentIds: [part.componentId],
          location: toAssembly([0, 0, z], part.transform),
          causes: ['curvature'],
          meridional: [s, s],
          circumferential: null,
          sqrtRt: { below: flipped ? highSide : lowSide, above: flipped ? lowSide : highSide },
        });
      }
    }
  }

  // ---------------------------------------------------------------- inside a transition ring
  // The crotch, where one wall becomes two: the head leg below it on the run, the skirt leg a
  // branch, whose end is the skirt's seam. Distances to that seam run through the crotch.
  const crotchOf = new Map<string, { s: number; apex: number }>();
  for (const part of model.parts) {
    if (part.status !== 'drawn' || !part.crotch || !part.hostSurface?.seat || !path.has(part.componentId)) continue;
    const crotch = part.crotch;
    const flipped = part.transform.flipped;
    // The head's tangent line, where the ring carries the head's flange and knuckle.
    const tangent = part.carriedTangentLine;
    if (tangent) {
      const st = path.at(part.componentId, [tangent.meridianPoint[0], 0, tangent.meridianPoint[1]]);
      const root = Math.sqrt(tangent.radius * tangent.thickness);
      if (st !== undefined) {
        discontinuities.push({
          id: `${part.componentId}:tangent-line`,
          kind: 'tangent_line',
          componentId: part.componentId,
          componentIds: [part.componentId],
          location: toAssembly([0, 0, tangent.z], part.transform),
          causes: ['curvature'],
          meridional: [st, st],
          circumferential: null,
          sqrtRt: { below: root, above: root },
          ...traceOf(part, 'tangent-inside', 'tangent-outside', tangent.thickness),
        });
      }
    }
    const s = path.at(part.componentId, [crotch.meridianPoint[0], 0, crotch.meridianPoint[1]]);
    if (s === undefined) continue;
    crotchOf.set(part.componentId, { s, apex: crotch.apexZ });
    const head = Math.sqrt(crotch.below.radius * crotch.below.thickness);
    const upper = Math.sqrt(crotch.above.radius * crotch.above.thickness);
    discontinuities.push({
      id: `${part.componentId}:crotch`,
      kind: 'junction',
      componentId: part.componentId,
      componentIds: [part.componentId],
      location: toAssembly([0, 0, crotch.apexZ], part.transform),
      causes: ['thickness', 'branch'],
      meridional: [s, s],
      circumferential: null,
      sqrtRt: { below: flipped ? upper : head, above: flipped ? head : upper },
    });
  }

  // ---------------------------------------------------------------- openings and attachments
  for (const part of model.parts) {
    if (part.status !== 'drawn' || !part.hostId || !part.mount || !part.localPlacement) continue;
    // Butt-welded to the end of its host's leg: a seam at the end of a branch, not a patch of wall.
    if (part.butt && part.hostId) {
      const host = parts.get(part.hostId);
      const crotch = crotchOf.get(part.hostId);
      const seat = host?.hostSurface?.seat;
      if (!host || !crotch || !seat) continue;
      const legMid = (seat.insideRadius + seat.outsideRadius) / 2;
      const skirtMid = (part.butt.insideRadius + part.butt.outsideRadius) / 2;
      discontinuities.push({
        id: `${host.componentId}:seat:${part.componentId}:seam`,
        kind: 'weld_seam',
        componentId: host.componentId,
        componentIds: [host.componentId, part.componentId],
        location: toAssembly([0, 0, seat.z], part.transform),
        causes: ['weld'],
        meridional: [crotch.s, crotch.s],
        circumferential: null,
        sqrtRt: { below: Math.sqrt(skirtMid * part.butt.wall.thickness), above: Math.sqrt(legMid * seat.wall.thickness) },
        category: 'B',
        branch: { id: `${host.componentId}:skirt-leg`, length: crotch.apex - seat.z },
        ...traceOf(host, 'skirt-leg-inside', 'skirt-leg-outside'),
      });
      continue;
    }
    const host = parts.get(part.hostId);
    if (!host?.hostSurface || !path.has(host.componentId)) continue;
    const surface = host.hostSurface;
    const local = part.localPlacement;
    const origin = part.mount.origin;
    const s = path.at(host.componentId, origin);
    if (s === undefined) continue;

    // The footprint along the meridian, from the host's own surface either side of the anchor.
    const offsetHalf = part.neck
      ? Math.max(part.footprint ?? part.neck.outsideRadius, part.neck.pad?.reach ?? 0)
      : (part.attachment?.axial ?? 0) / 2;
    const [low, high] = surface.offsetRange;
    const sideAt = (offset: number) => {
      const clamped = Math.max(low, Math.min(high, offset));
      return path.at(host.componentId, surface.frameAt(clamped, local.azimuth).origin) ?? s;
    };
    const ends = [sideAt(local.axialOffset - offsetHalf), sideAt(local.axialOffset + offsetHalf)];
    const meridional: [number, number] = [Math.min(...ends, s), Math.max(...ends, s)];

    const wall = surface.wallAt(local.axialOffset);
    const radius = wall.surface.principalRadii[1];
    const component = components.get(part.componentId);
    let circumferential: Discontinuity['circumferential'];
    if (part.neck) {
      let half = Math.max(part.neck.outsideRadius, part.neck.pad?.reach ?? 0);
      const offset = component?.dimensions[Sym.NOZZLE_OFFSET];
      const course = surface.course;
      if (part.kind === Kind.HILLSIDE_NOZZLE && offset !== undefined && course) {
        // An opening off the vessel's axis spreads further round the shell than across it.
        const ro = course.outsideRadiusAt(local.axialOffset);
        const r = part.neck.outsideRadius;
        const spread = Math.asin(Math.min(1, (offset + r) / ro)) - Math.asin(Math.max(-1, (offset - r) / ro));
        half = Math.max(half, ((radius ?? ro) * spread) / 2);
      }
      circumferential = { azimuth: azimuthOf(toAssembly(origin, part.transform)), halfWidth: half };
    } else if (part.attachment && part.attachment.circumferentialDeg < 360) {
      circumferential = {
        azimuth: azimuthOf(toAssembly(origin, part.transform)),
        halfWidth: ((radius ?? 0) * part.attachment.circumferentialDeg * Math.PI) / 360,
      };
    } else {
      circumferential = null;
    }
    const root = Math.sqrt((radius ?? part.neck?.outsideRadius ?? 0) * wall.thickness);
    discontinuities.push({
      id: `${host.componentId}:${part.neck ? 'opening' : 'wall'}:${part.componentId}`,
      kind: part.neck ? 'opening' : 'attachment',
      componentId: host.componentId,
      componentIds: [host.componentId, part.componentId],
      location: toAssembly(origin, part.transform),
      causes: [part.neck ? 'opening' : 'attachment'],
      meridional,
      circumferential,
      sqrtRt: { below: root, above: root },
    });
  }

  // ---------------------------------------------------------------- how close they are
  // A seam disturbs no membrane solution, so it is never one of a pair.
  const geometric = discontinuities.filter((d) => d.kind !== 'weld_seam');
  const seams = discontinuities.filter((d) => d.kind === 'weld_seam');
  const proximities: Proximity[] = [];
  for (let i = 0; i < geometric.length; i++) {
    for (let j = i + 1; j < geometric.length; j++) {
      proximities.push(proximity(geometric[i], geometric[j]));
    }
  }
  proximities.sort((a, b) => a.distance - b.distance);

  // ---------------------------------------------------------------- what the rules read
  const measured: Record<string, Record<string, Measured>> = {};
  const layoutRevision = definition.layoutRevision ?? null;
  const record = (componentId: string, symbol: string, value: number, basis: string, fillable: boolean, unit: Measured['unit'] = 'mm') => {
    (measured[componentId] ??= {})[symbol] = { value, unit, basis, fillable, layoutRevision };
  };
  const byId = new Map(discontinuities.map((d) => [d.id, d]));

  // §4.5.13: the clear spacing between two necks' outside surfaces on the same host.
  const openings = discontinuities.filter((d) => d.kind === 'opening');
  for (const opening of openings) {
    const nozzle = parts.get(opening.componentIds[1]);
    if (!nozzle?.neck) continue;
    let best: { value: number; other: string } | undefined;
    for (const other of openings) {
      if (other === opening || other.componentId !== opening.componentId) continue;
      const neighbour = parts.get(other.componentIds[1]);
      if (!neighbour?.neck) continue;
      const value = clearSpacing(opening, nozzle, other, neighbour);
      if (!best || value < best.value) best = { value, other: neighbour.name };
    }
    if (best) {
      record(
        nozzle.componentId,
        Sym.NOZZLE_SPACING,
        best.value,
        `Chord between the outside surfaces of the necks of ${nozzle.name} and ${best.other} on the outside of their host — shorter than along the surface, so conservative`,
        true
      );
    }
  }

  // EN 13445-3 9.7's w and CODAP C5.1's x: from the outside of the opening's neck or pad, along
  // the surface, to the nearest change of the wall itself — a junction, a tangent line or a
  // knuckle. Not another opening or an attachment, which are their own rules; not a weld seam,
  // which changes nothing geometric.
  // EN 13445-3 9.7.2's kind of the discontinuity w runs to, which its check needs beside w since
  // the groups are priced up to five times apart. Only the seven kinds 9.7.2 lists: anything else —
  // a thickness step on one axis, a tank's bottom or roof joint, an end's own knuckle — has none,
  // and the check is left to say so rather than be handed a guess.
  const CONES = new Set<string>([Kind.CONICAL_SHELL, Kind.ECCENTRIC_CONICAL_SHELL]);
  const DISHED = new Set<string>([Kind.ELLIPSOIDAL_HEAD, Kind.TORISPHERICAL_HEAD, Kind.HEMISPHERICAL_HEAD]);
  const FLAT = new Set<string>([
    Kind.FLAT_HEAD, Kind.INTEGRAL_FLANGE, Kind.LOOSE_FLANGE,
    Kind.U_TUBE_TUBESHEET, Kind.FIXED_TUBESHEET, Kind.FLOATING_TUBESHEET_IMMERSED,
    Kind.FLOATING_TUBESHEET_EXTERNALLY_SEALED, Kind.FLOATING_TUBESHEET_INTERNALLY_SEALED,
  ]);
  const BELLOWS = new Set<string>([
    Kind.U_SHAPED_BELLOWS_AS_FORMED, Kind.U_SHAPED_BELLOWS_ANNEALED, Kind.U_SHAPED_REINFORCED_BELLOWS_AS_FORMED,
    Kind.U_SHAPED_REINFORCED_BELLOWS_ANNEALED, Kind.TOROIDAL_BELLOWS,
  ]);
  const COVERS = new Set<string>([Kind.SPHERICALLY_DISHED_COVER, Kind.DISHED_COVER_TYPE_B, Kind.DISHED_COVER_TYPE_C, Kind.DISHED_COVER_TYPE_D]);
  /** Whether a cone meets the discontinuity at its larger end: its port there is the wider of its two. */
  const atLargeEnd = (coneId: string, at: Discontinuity): boolean | undefined => {
    const radius = (side: 'lower' | 'upper') => ports.find((p) => p.componentId === coneId && p.key === side)?.meanRadius;
    const side = (['lower', 'upper'] as const).find((k) => {
      const s = path.end(coneId, k);
      return s !== undefined && Math.abs(s - at.meridional[0]) < 0.5;
    });
    if (!side) return undefined;
    const here = radius(side);
    const there = radius(side === 'lower' ? 'upper' : 'lower');
    return here === undefined || there === undefined ? undefined : here > there;
  };
  const en13445Kind = (hostId: string, at: Discontinuity): { kind: number; clause: string; what: string } | undefined => {
    const host = parts.get(hostId);
    if (!host) return undefined;
    // What the host meets there: the other side of a junction, or the end whose own tangent line
    // or knuckle it is.
    const other = at.componentIds.find((id) => id !== hostId);
    const meets = other !== undefined ? parts.get(other) : at.componentIds.includes(hostId) ? undefined : parts.get(at.componentId);
    if (host.kind === Kind.CYLINDRICAL_SHELL) {
      if (!meets) return undefined;
      if (DISHED.has(meets.kind)) return { kind: 1, clause: '9.7.2.1 a)', what: 'a cylinder at a dished end' };
      if (FLAT.has(meets.kind) || COVERS.has(meets.kind)) return { kind: 1, clause: '9.7.2.1 a)', what: 'a cylinder at a flat end or a flange' };
      if (CONES.has(meets.kind) && at.kind === 'junction') {
        const large = atLargeEnd(meets.componentId, at);
        if (large === true) return { kind: 1, clause: '9.7.2.1 a)', what: "a cylinder at a cone's large end" };
        if (large === false) return { kind: 2, clause: '9.7.2.1 b)', what: "a cylinder at a cone's small end" };
        return undefined;
      }
      if (BELLOWS.has(meets.kind)) return { kind: 3, clause: '9.7.2.1 c)', what: 'a cylinder at an expansion bellows' };
      // Not a bellows: thick plate formed into a torus and an annular plate, which carries a
      // discontinuity moment as a cone's small end does. So the most demanding group, never none:
      // no kind would skip 9.7 for the opening altogether (TRESCA DBR, 2026-12-11).
      if (meets.kind === Kind.FLANGED_AND_FLUED_EXPANSION_JOINT) {
        return { kind: 2, clause: '9.7.2.1 b)', what: 'a cylinder at a flanged-and-flued expansion joint, read with the moment-carrying junctions' };
      }
      // Two cylinders: a discontinuity only where the axis turns. One axis is a thickness step.
      if (meets.kind === Kind.CYLINDRICAL_SHELL && at.causes.includes('slope')) {
        return { kind: 2, clause: '9.7.2.1 b)', what: 'a cylinder at another cylinder on a different axis' };
      }
      return undefined;
    }
    if (CONES.has(host.kind) && at.kind === 'junction' && at.componentIds.includes(hostId)) {
      const large = atLargeEnd(hostId, at);
      if (large === true) return { kind: 4, clause: '9.7.2.2 a)', what: "a cone at its large end" };
      if (large === false) return { kind: 5, clause: '9.7.2.2 b)', what: "a cone at its small end" };
      return undefined;
    }
    if (COVERS.has(host.kind) && at.kind === 'junction' && at.componentIds.includes(hostId)) {
      return { kind: 6, clause: '9.7.2.3', what: 'a bolted spherical cover at its flange' };
    }
    if (host.kind === Kind.HEMISPHERICAL_HEAD && at.kind !== 'knuckle' && at.componentIds.includes(hostId)) {
      return { kind: 7, clause: '9.7.2.5', what: 'a hemispherical end at its junction' };
    }
    return undefined;
  };

  const WALL_CHANGES = new Set<DiscontinuityKind>(['junction', 'tangent_line', 'knuckle']);
  const wallChanges = discontinuities.filter((d) => WALL_CHANGES.has(d.kind));
  for (const opening of openings) {
    const nozzle = parts.get(opening.componentIds[1]);
    if (!nozzle?.neck) continue;
    let nearest: { distance: number; at: Discontinuity } | undefined;
    for (const change of wallChanges) {
      const { distance } = proximity(opening, change);
      if (!nearest || distance < nearest.distance) nearest = { distance, at: change };
    }
    if (!nearest) continue;
    const what = `${nearest.at.kind.replace('_', ' ')} (${nearest.at.causes.join(', ')}) of ${nearest.at.componentIds.map((id) => parts.get(id)?.name ?? id).join(' / ')}`;
    const basis = `From the outside of ${nozzle.name}'s neck or pad, along the surface, to the nearest ${what}, nominal`;
    record(nozzle.componentId, Sym.DISCONTINUITY_DISTANCE, nearest.distance, basis, true);
    record(nozzle.componentId, Sym.DISTANCE_TO_DISCONTINUITY, nearest.distance, basis, true);
    const kind = en13445Kind(opening.componentId, nearest.at);
    if (kind) {
      record(nozzle.componentId, Sym.DISCONTINUITY_KIND, kind.kind, `EN 13445-3 ${kind.clause}: ${kind.what}, at the ${what}`, true, 'none');
    }
  }

  // EN 13445-3 9.6's L_b: centre to centre with the nearest other opening on the same host.
  for (const opening of openings) {
    const nozzle = parts.get(opening.componentIds[1]);
    if (!nozzle?.neck) continue;
    let best: { value: number; other: string } | undefined;
    for (const other of openings) {
      if (other === opening || other.componentId !== opening.componentId) continue;
      const neighbour = parts.get(other.componentIds[1]);
      if (!neighbour?.neck) continue;
      const value = centreSpacing(opening, other);
      if (!best || value < best.value) best = { value, other: neighbour.name };
    }
    if (best) {
      record(
        nozzle.componentId,
        Sym.NEIGHBOUR_CENTRE_DISTANCE,
        best.value,
        `Chord between the centres of ${nozzle.name} and ${best.other} on the outside of their host, nominal`,
        true
      );
    }
  }

  // §4.15.3: a saddle's axis to the nearer end that stiffens the shell, along the vessel axis —
  // a head's tangent line, or the face of a plate the shell is welded to. A tubesheet is one: a
  // saddle on an exchanger's shell is measured to it, never across it to the channel's bonnet,
  // which is what the saddle's own drawing reads too.
  const tangentLines = model.parts
    .filter((p) => p.status === 'drawn' && FORMED_HEADS.has(p.kind) && !p.transform.turn)
    .map((p) => toAssembly([0, 0, p.tangentLine ?? 0], p.transform)[2]);
  for (const p of model.parts) {
    // Along the vessel axis: a plate past a pipe bend is not on it.
    if (p.status !== 'drawn' || !STIFFENING_PLATES.has(p.kind) || p.transform.turn) continue;
    for (const l of p.landmarks) {
      if (l.junction) tangentLines.push(toAssembly([0, 0, l.z], p.transform)[2]);
    }
  }
  for (const part of model.parts) {
    if (part.kind !== Kind.SADDLE_SUPPORT || part.status !== 'drawn' || !part.mount || tangentLines.length === 0 || part.transform.turn) continue;
    const z = toAssembly(part.mount.origin, part.transform)[2];
    const value = Math.min(...tangentLines.map((t) => Math.abs(z - t)));
    record(
      part.componentId,
      Sym.SADDLE_DISTANCE,
      value,
      'Along the vessel axis, from the saddle centre to the nearer head tangent line or stiffening plate, nominal',
      true
    );
  }

  // §4.15.5.5: a lug or a leg to the nearer of a discontinuity and a Category A or B seam. The
  // circumferential seams are known; the longitudinal ones are not, so this is an upper bound.
  for (const part of model.parts) {
    if ((part.kind !== Kind.LUG_SUPPORT && part.kind !== Kind.LEG_SUPPORT) || part.status !== 'drawn' || !part.hostId) continue;
    const own = byId.get(`${part.hostId}:wall:${part.componentId}`);
    if (!own) continue;
    const nearest = [
      ...proximities.filter((p) => p.between.includes(own.id)).map((p) => p.distance),
      ...seams.map((seam) => proximity(own, seam).distance),
    ].reduce((a, b) => Math.min(a, b), Infinity);
    if (!Number.isFinite(nearest)) continue;
    record(
      part.componentId,
      Sym.SUPPORT_TO_DISCONTINUITY,
      nearest,
      'Nearest geometric discontinuity or circumferential weld seam, edge to edge along the surface; longitudinal (Category A) seams are not modelled, so this is an upper bound',
      false
    );
  }

  // ---------------------------------------------------------------- stated against measured
  const issues: MeasurementIssue[] = [];
  for (const [componentId, symbols] of Object.entries(measured)) {
    const component = components.get(componentId);
    for (const [symbol, value] of Object.entries(symbols)) {
      const stated = component?.dimensions[symbol];
      if (stated === undefined || !Number.isFinite(stated)) continue;
      const delta = stated - value.value;
      // A kind is the same or it is not: no tolerance.
      const tolerance = value.unit === 'none' ? 0 : Math.max(1, 0.01 * value.value);
      // An upper bound is contradicted only by a statement that the support is further away.
      const contradicts = value.fillable ? Math.abs(delta) > tolerance : delta > tolerance;
      if (!contradicts) continue;
      issues.push({
        componentId,
        symbol,
        stated,
        measured: value.value,
        delta,
        message: `${component?.name ?? componentId}: ${symbol} is stated as ${mm(stated)} but the layout measures ${mm(value.value)}${value.fillable ? '' : ' at most'}`,
      });
    }
  }

  return {
    zoneFactor: ZONE_FACTOR,
    discontinuities,
    proximities,
    measured,
    issues,
    influenceAssumption: KERNEL_AXISYMMETRY.find((d) => d.rule === 'zones: √(R·t)')!,
  };
}

/** How far apart two discontinuities are along the vessel's surface, and whether their zones overlap. */
function proximity(a: Discontinuity, b: Discontinuity): Proximity {
  const [lower, upper] = a.meridional[0] <= b.meridional[0] ? [a, b] : [b, a];
  // Along a branch, then along the run between the two branch points, then down the other.
  const down = (d: Discontinuity) => d.branch?.length ?? 0;
  const gapAlong =
    a.branch && b.branch && a.branch.id === b.branch.id
      ? Math.abs(down(a) - down(b))
      : Math.max(0, upper.meridional[0] - lower.meridional[1]) + down(a) + down(b);
  let gapRound = 0;
  if (a.circumferential && b.circumferential) {
    let angle = Math.abs(a.circumferential.azimuth - b.circumferential.azimuth) % 360;
    if (angle > 180) angle = 360 - angle;
    const radius = Math.min(radiusOf(a), radiusOf(b));
    gapRound = Math.max(0, (radius * angle * Math.PI) / 180 - a.circumferential.halfWidth - b.circumferential.halfWidth);
  }
  const distance = Math.hypot(gapAlong, gapRound);
  // Facing sides when one lies along the meridian from the other; the larger of each otherwise.
  // §5.2.2.2.b.2 separates two regions by 1.25·√((R1+R2)(t1+t2)) — 2.5·√(R·t) for two equal
  // walls, ONE zone between them and not one from each — so the factor applies to their mean.
  const reach =
    (gapAlong > 0
      ? lower.sqrtRt.above + upper.sqrtRt.below
      : Math.max(a.sqrtRt.below, a.sqrtRt.above) + Math.max(b.sqrtRt.below, b.sqrtRt.above)) / 2;
  const sameWall = a.componentId === b.componentId;
  const threshold = ZONE_FACTOR * reach;
  return {
    between: [a.id, b.id],
    distance,
    basis: sameWall
      ? 'Developed surface of one part: along its meridian and round it'
      : 'Mid-surface meridians summed across the run, and round the smaller of the two radii',
    threshold,
    overlap: distance < threshold,
  };
}

/** How far a discontinuity stands from the vessel axis: the radius it is measured round at. */
function radiusOf(d: Discontinuity): number {
  return Math.hypot(d.location[0], d.location[1]);
}

/**
 * The clear spacing between two necks on one host: the chord between their centres on the
 * outside surface, less each neck's extent along it — an ellipse for a neck that does not stand
 * normal to the wall, so the extent depends on the direction.
 */
function centreChord(a: Discontinuity, b: Discontinuity): { along: number; round: number; centres: number } {
  const along = ((a.meridional[0] + a.meridional[1]) - (b.meridional[0] + b.meridional[1])) / 2;
  let angle = Math.abs((a.circumferential?.azimuth ?? 0) - (b.circumferential?.azimuth ?? 0)) % 360;
  if (angle > 180) angle = 360 - angle;
  const radius = Math.min(radiusOf(a), radiusOf(b));
  const round = 2 * radius * Math.sin((angle * Math.PI) / 360);
  return { along, round, centres: Math.hypot(along, round) };
}

/** The chord between two openings' centres on the outside of their host. */
function centreSpacing(a: Discontinuity, b: Discontinuity): number {
  return centreChord(a, b).centres;
}

function clearSpacing(a: Discontinuity, partA: BuiltPart, b: Discontinuity, partB: BuiltPart): number {
  const { along, round, centres } = centreChord(a, b);
  if (centres === 0) return 0;
  const extent = (part: BuiltPart) => {
    const neck = part.neck!;
    // Semi-axes of the hole on the developed surface: along the meridian and round it.
    const m = Math.max(part.footprint ?? neck.outsideRadius, neck.outsideRadius);
    const c = neck.outsideRadius;
    const cos = along / centres;
    const sin = round / centres;
    return (m * c) / Math.hypot(c * cos, m * sin);
  };
  return Math.max(0, centres - extent(partA) - extent(partB));
}
