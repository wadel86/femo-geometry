// Builds an assembly from its definition: stacks the axial run, places the mounted parts on
// their hosts through their semantic anchors, and cuts the openings.
//
// Rebuilds are incremental. Every part is built in its own frame and cached under a key made of
// exactly what it depends on, then put in place by a transform that costs nothing to change. So
// lengthening the bottom course moves everything above it without a single boolean, and moving
// one nozzle re-cuts its host and rebuilds that nozzle only.
import {
  ANALYSIS_KINDS,
  AnchorError,
  BuildError,
  Kind,
  MAXIMUM_TAPER_RATIO,
  MINIMUM_TAPER_RATIO,
  NotDrawnError,
  RUN_KINDS_THAT_CLOSE,
  Sym,
  TUBESHEET_KINDS,
  note,
  scope,
  type AssemblyDefinition,
  type ComponentDefinition,
  type JointParameters,
  type Note,
  type Placement,
  type PlacementAnchor,
  type Scope,
} from '../definition.ts';
import { MOUNTED_BUILDERS } from '../builders/mounted.ts';
import { OPENING_CLEARANCE, mm } from '../builders/placing.ts';
import { RUN_BUILDERS } from '../builders/runParts.ts';
import { cylinderSurface } from '../builders/walls.ts';
import type {
  Attachment,
  BaffleSet,
  Copies,
  Crotch,
  FluidIdealisation,
  HostFrame,
  HostSurface,
  Idealisation,
  Junction,
  Landmark,
  PlaneRole,
  Mat3,
  MountedPart,
  Neck,
  TubeBundle,
  RunFrame,
  RunPart,
  Seat,
  TorisphereShape,
} from '../builders/types.ts';
import type { Bounds, GeometryKernel, Point2, Solid, Vec3 } from '../kernel/GeometryKernel.ts';
import { stableStringify } from '../hash.ts';
import { drilledHoles } from './drilledHoles.ts';

export type { Mat3, RunFrame } from '../builders/types.ts';

/**
 * Where a part's own frame sits in the assembly: optionally turned over (a half turn about X,
 * so z → −z and y → −y), then raised by `dz` along the axis — and, after a pipe bend, carried
 * into the frame the run turned into: `p = turn.origin + turn.matrix·(flip(p) + dz·Z)`.
 */
export interface PartTransform {
  readonly flipped: boolean;
  readonly dz: number;
  /**
   * The outlet frame of the last pipe bend before the part, in the assembly's frame; `dz` is then
   * measured along that frame's Z from its origin. Absent — every part before the first bend, and
   * every vessel — the run's axis is the assembly's Z, as it always was.
   */
  readonly turn?: RunFrame;
}

/** `analysis` is a component that is an analysis rather than a part: nothing to draw, nothing missing. */
export type PartStatus = 'drawn' | 'not_drawn' | 'failed' | 'analysis';

/** An opening cut into a host, described in the host's frame for naming its edges. */
export interface Opening {
  readonly componentId: string;
  readonly name: string;
  readonly frame: HostFrame;
  readonly radius: number;
  /** Its radius on the host's inside surface, where that differs from `radius`: a conical cut. */
  readonly insideRadius?: number;
  /**
   * For a cone about the opening's own axis: how much its radius grows per millimetre inward,
   * from `radius` at the frame's origin — its edges on a cylinder are at no one radius.
   */
  readonly taper?: number;
  /** How far into the host, along the axis from the frame's origin, the opening was cut. */
  readonly depth: number;
  /** Which surface of the host a point of the opening lies on. */
  readonly sideOf: (point: Vec3) => 'inside' | 'outside';
}

export interface BuiltPart {
  readonly componentId: string;
  readonly name: string;
  readonly kind: string;
  readonly hostId: string | null;
  readonly status: PartStatus;
  /** Why the part is not drawn, or failed — naming the anchor when that is what failed. */
  readonly message?: string;
  /** Mounted parts share their host's transform: they are built in its frame. */
  readonly transform: PartTransform;
  /** In the part's frame (the host's, for a mounted part). */
  readonly solids: readonly Solid[];
  /** Repeats of the solids, parallel to them. */
  readonly copies?: Copies;
  readonly landmarks: readonly Landmark[];
  /** The plane faces of its first solid that have a name, in its frame. */
  readonly planes?: readonly PlaneRole[];
  /** The openings cut into this part. */
  readonly openings: readonly Opening[];
  /** For a mounted part: where it stands on its host, in the host's frame. */
  readonly mount?: HostFrame;
  /** For a mounted part: the placement used, stated or defaulted. */
  readonly placement?: Placement;
  /** For a mounted part: half its extent along the host's offset. */
  readonly footprint?: number;
  /** For a part that can carry mounted ones: the range their offset may take. */
  readonly hostOffsetRange?: readonly [number, number];
  /** For a part that can carry mounted ones: the surface it offers them. */
  readonly hostAnchor?: PlacementAnchor;
  /** For a part that can carry mounted ones: the surface itself, in the part's frame. */
  readonly hostSurface?: HostSurface;
  /** For a part of the run: where it meets its neighbours, in its own frame — `upper` in `outlet`'s, where it has one. */
  readonly junctions?: { readonly lower: Junction | null; readonly upper: Junction | null };
  /**
   * For a part that turns the run, a pipe bend: where its `upper` junction's frame is in the
   * assembly — the junction at its origin, square to its Z. The next part of the run stands on it.
   */
  readonly outlet?: PartTransform;
  /**
   * For a revolved wall turned about its own axis to move its seam clear of its openings: the
   * degrees it was turned by, its seam now at that azimuth. Absent, the seam is at 0. A solid
   * built against the wall's bore in the host's frame — a bundle's bypass region — turns with it,
   * or it brings its own seam at 0 back onto the wall.
   */
  readonly seamAzimuth?: number;
  /** For a part of the run: its mid-surface meridian, in its own frame. */
  readonly meridian?: readonly Point2[];
  /** Parallel to `meridian`, where it states them: the centres of its circles, in its own frame. */
  readonly centres?: readonly Point2[];
  /** For a formed head: the height of its tangent line above its lower junction. */
  readonly tangentLine?: number;
  /** For a head drawn from a seam: where its meridian begins on the full head's, from the tangent line. */
  readonly meridianStart?: number;
  /** For a transition ring: its crotch, in its own frame. */
  readonly crotch?: Crotch;
  /** For a transition ring carrying a head's knuckle: the head's tangent line, in its own frame. */
  readonly carriedTangentLine?: RunPart['carriedTangentLine'];
  /** Where the part is drawn as an idealisation of itself, and what that left out. */
  readonly idealisations?: readonly Idealisation[];
  /** How the part stands in a fluid domain, in its own frame; absent, a wall. */
  readonly fluid?: FluidIdealisation;
  /** For a mounted part: its placement in its host's frame, mirrored when the host is turned over. */
  readonly localPlacement?: Placement;
  readonly neck?: Neck;
  readonly attachment?: Attachment;
  /** For a part butt-welded to its host's seat: its end there, in its host's frame. */
  readonly butt?: Seat;
  /** For a skirt: the plane it stands on, along its host's axis in the host's frame. */
  readonly standsAt?: number;
  /** For a saddle: the direction out through its base and the base plane's distance, in its host's frame. */
  readonly restsOn?: { readonly direction: Vec3; readonly distance: number };
  /** For a tube bundle: its pattern and where its tubes end, in its host's frame. */
  readonly bundle?: TubeBundle;
  /** For segmental baffles: where each stands and which way its window faces, in its host's frame. */
  readonly baffles?: BaffleSet;
  readonly notes: readonly Note[];
  /** Why a part is not drawn, or failed: the parameter, the limit and the value seen. */
  readonly scope?: Scope;
}

export interface AssemblyModel {
  readonly parts: readonly BuiltPart[];
}

const CLOSURE_OR_FLAT: ReadonlySet<string> = RUN_KINDS_THAT_CLOSE;
const COURSES: ReadonlySet<string> = new Set([Kind.CYLINDRICAL_SHELL, Kind.CONICAL_SHELL]);

/**
 * Run parts whose body is a plain solid of revolution — nothing in it but the swept profile — so
 * turning it about Z changes its seam and nothing else. Not a flange or a tubesheet (bolt and tube
 * holes), a cover (bolts), a convoluted or special vessel, nor a bend.
 */
const REVOLVED: ReadonlySet<string> = new Set([
  Kind.CYLINDRICAL_SHELL,
  Kind.CONICAL_SHELL,
  Kind.SPHERICAL_SHELL,
  Kind.HEMISPHERICAL_HEAD,
  Kind.TORISPHERICAL_HEAD,
  Kind.ELLIPSOIDAL_HEAD,
  Kind.PIPE_SEGMENT,
  Kind.VALVE_BODY,
]);

/**
 * Degrees to turn a revolved wall so its seam, swept from azimuth 0, lies mid-way across the
 * widest gap between its openings' azimuths — or 0, leaving the wall as drawn, when no opening
 * reaches azimuth 0 (its half-width asin(r/ρ), plus a degree). An opening on the axis (a head's
 * pole) has no azimuth and reaches no seam.
 */
function seamAzimuth(openings: readonly { readonly origin: Vec3; readonly radius: number }[]): number {
  const around = openings
    .map((o) => ({ rho: Math.hypot(o.origin[0], o.origin[1]), radius: o.radius, origin: o.origin }))
    .filter((o) => o.rho > 1)
    .map((o) => ({
      azimuth: ((Math.atan2(o.origin[1], o.origin[0]) * 180) / Math.PI + 360) % 360,
      half: (Math.asin(Math.min(1, o.radius / o.rho)) * 180) / Math.PI + 1,
    }))
    .sort((a, b) => a.azimuth - b.azimuth);
  const reaches = around.some((o) => Math.min(o.azimuth, 360 - o.azimuth) < o.half);
  if (!reaches) return 0;
  let best = { gap: -1, middle: 0 };
  around.forEach((o, i) => {
    const next = i + 1 < around.length ? around[i + 1]!.azimuth : around[0]!.azimuth + 360;
    const gap = next - o.azimuth;
    if (gap > best.gap + 1e-9) best = { gap, middle: (o.azimuth + gap / 2) % 360 };
  });
  return best.middle;
}

const IDENTITY: PartTransform = { flipped: false, dz: 0 };

export interface BuildOptions {
  /**
   * Where a revolved wall's seam lies. `at_zero`, the default: where its profile was swept
   * from, azimuth 0, on every wall — what the structural mesher re-seats for itself (TRESCA
   * MESH's D37), and what every part cut against a host's own solid or bore also has. Turning
   * the walls alone left them disagreeing with their heads, supports and pads (2026-11-25).
   * `clear_of_openings`: every revolved wall along one axis turned together, its seam mid-way
   * across the widest gap between their openings — for a fluid domain, whose swept mesh cannot
   * take a seam ending on a baffle's circle under a nozzle (E-101).
   */
  readonly seams?: 'at_zero' | 'clear_of_openings';
}

/** Parts whose kind has a builder, and a sensible default place on each kind of host. */
export class AssemblyBuilder {
  private readonly kernel: GeometryKernel;
  private readonly cacheLimit: number;
  private readonly runCache = new Map<string, RunPart>();
  private readonly mountedCache = new Map<string, MountedPart>();
  private readonly piercedCache = new Map<string, Solid>();

  constructor(kernel: GeometryKernel, cacheLimit = 256) {
    this.kernel = kernel;
    this.cacheLimit = cacheLimit;
  }

  build(definition: AssemblyDefinition, options: BuildOptions = {}): AssemblyModel {
    const byId = new Map(definition.components.map((c) => [c.id, c]));
    const reversed = new Set(definition.reversed);
    const results = new Map<string, BuiltPart>();
    for (const component of definition.components) {
      if (ANALYSIS_KINDS.has(component.kind)) results.set(component.id, analysis(component));
    }
    const run = runOrder(definition.components);

    // ---------------------------------------------------------------- the axial run
    const runParts = new Map<
      string,
      { part: RunPart; key: string; transform: PartTransform; thicken?: (extra: number) => Solid }
    >();
    let cursor = 0;
    // A run is laid along one axis until a pipe bend turns it; after one, along the bend's outlet,
    // with the cursor measured from it. Absent, the assembly's own Z.
    let frame: RunFrame | undefined;
    let lostAt: ComponentDefinition | undefined;

    run.forEach((component, index) => {
      const below = run[index - 1];
      const above = run[index + 1];
      const closesBottom = CLOSURE_OR_FLAT.has(component.kind) && index === 0 && run.length > 1;

      const builder = RUN_BUILDERS[component.kind];
      if (!builder) {
        results.set(component.id, notDrawn(component));
        return;
      }
      if (lostAt) {
        results.set(component.id, {
          ...notDrawn(component),
          message: `${component.name} follows ${lostAt.name}, a pipe bend that is not drawn: where the run goes after it is not known`,
          scope: scope('not_built', 'position', `${lostAt.name} drawn`, `after ${lostAt.name}, not drawn`),
        });
        return;
      }
      const neighbour = closesBottom ? above : below;
      const sphere = component.kind === Kind.SPHERICAL_SHELL;
      const annular = component.kind === Kind.FLAT_HEAD && component.dimensions[Sym.ANNULUS_INSIDE_DIAMETER] !== undefined;
      const context = {
        neighbourOutsideRadius: outsideRadiusOf(neighbour),
        neighbourInsideDiameter: insideDiameterOf(neighbour),
        hubDown:
          component.kind === Kind.INTEGRAL_FLANGE || component.kind === Kind.LOOSE_FLANGE
            ? below !== undefined && COURSES.has(below.kind)
            : undefined,
        // Only a sphere is cut to its neighbours; nothing else's cache key carries them.
        belowInsideDiameter: sphere ? insideDiameterOf(below) : undefined,
        aboveInsideDiameter: sphere ? insideDiameterOf(above) : undefined,
        // An annular flat end meets the course in its bore on that course's own wall.
        aboveOutsideRadius: annular ? outsideRadiusOf(above) : undefined,
        // A transition ring that carries the head's flange and knuckle: the head is drawn from
        // the seam on, and the ring reads the head's own shape rather than restating it.
        seamDistance:
          closesBottom && component.kind === Kind.TORISPHERICAL_HEAD && carriesHead(above)
            ? above!.dimensions[Sym.HEAD_SEAM_DISTANCE]
            : undefined,
        headBelow: component.kind === Kind.FORGED_TRANSITION_RING && index === 1 ? torisphereOf(below) : undefined,
      };
      const key = stableStringify({ kind: component.kind, dimensions: component.dimensions, context });

      let part: RunPart;
      try {
        part = this.remember(this.runCache, key, () => builder(component, { kernel: this.kernel, ...context }));
      } catch (error) {
        // A part that cannot be drawn honestly from what it states is not drawn, not failed.
        results.set(
          component.id,
          error instanceof NotDrawnError ? { ...notDrawn(component), message: error.message, scope: error.scope } : failed(component, error)
        );
        // A course left out leaves the axis where it was; a bend left out leaves no direction at all.
        if (component.kind === Kind.PIPE_BEND) lostAt = component;
        return;
      }

      let transform: PartTransform;
      const turn = frame ? { turn: frame } : {};
      if (closesBottom) {
        transform = { flipped: true, dz: cursor, ...turn };
      } else if (reversed.has(component.id) && !CLOSURE_OR_FLAT.has(component.kind) && !part.outlet) {
        // A bend is not turned over: its inlet is where the run arrives, whichever way it is listed.
        transform = { flipped: true, dz: cursor + part.height, ...turn };
        cursor += part.height;
      } else {
        transform = { flipped: false, dz: cursor, ...turn };
        cursor += part.height;
      }
      // A bend turns the run: what follows stands on its outlet, from its origin.
      const outlet = outletFrame(part, transform);
      if (outlet) {
        frame = outlet;
        cursor = 0;
      }

      // The same part, its wall thicker outward: what a pad laid on it is cut from.
      const wall = component.dimensions[Sym.THICKNESS];
      const thicken =
        wall === undefined
          ? undefined
          : (extra: number): Solid => {
              // Every wall it states, a knuckle's or a flare's too: thickened alone, the cone would
              // meet its own arcs in steps that are not there.
              const dimensions: Record<string, number> = { ...component.dimensions, [Sym.THICKNESS]: wall + extra };
              for (const own of [Sym.KNUCKLE_THICKNESS, Sym.FLARE_THICKNESS]) {
                if (dimensions[own] !== undefined) dimensions[own] += extra;
              }
              // A pipe is stated outside-in, so thicker OUTWARD is a larger outside diameter too.
              if (dimensions[Sym.PIPE_OUTSIDE_DIAMETER] !== undefined) dimensions[Sym.PIPE_OUTSIDE_DIAMETER] += 2 * extra;
              const thicker = { ...component, dimensions };
              const thickKey = stableStringify({ kind: component.kind, dimensions: thicker.dimensions, context });
              return this.remember(this.runCache, thickKey, () => builder(thicker, { kernel: this.kernel, ...context })).solid;
            };
      runParts.set(component.id, { part, key, transform, thicken });
    });

    // Two walls of unequal thickness butt welded: the thicker is tapered to the thinner.
    for (let index = 0; index + 1 < run.length; index++) {
      const lower = runParts.get(run[index].id);
      const upper = runParts.get(run[index + 1].id);
      if (!lower || !upper) continue;
      // A bend's ends are not cut: its wall is a torus from end to end, with no straight length to
      // taper. A step in thickness at a bend stays a step, and its joint reports it.
      if (lower.part.outlet || upper.part.outlet) continue;
      const below = facing(lower.part, lower.transform, 'up');
      const above = facing(upper.part, upper.transform, 'down');
      if (!below || !above) continue;
      const jointId = `${run[index].id}:${below.end}~${run[index + 1].id}:${above.end}`;
      const parameters = definition.joints?.[jointId] ?? jointBetween(definition, run[index].id, run[index + 1].id);
      // Undeclared, a joint is what it always was: inside flush, tapered only where the bores match.
      const datum = parameters?.alignment;
      if (!taperable(below.junction, above.junction, datum !== undefined)) continue;
      const [thick, end, thin, thinPart, thinEnd] =
        weldedWidth(below.junction) > weldedWidth(above.junction)
          ? [lower, below.end, above.junction, upper, above.end]
          : [upper, above.end, below.junction, lower, below.end];
      const thickId = thick === lower ? run[index].id : run[index + 1].id;
      const thinId = thinPart === lower ? run[index].id : run[index + 1].id;
      const ratio = parameters?.taperRatio ?? MINIMUM_TAPER_RATIO;
      if (!(ratio >= MINIMUM_TAPER_RATIO && ratio <= MAXIMUM_TAPER_RATIO)) {
        // Outside its range the step is left as it is, and said: never faired at a ratio not asked for.
        const refused = note(
          `Taper at ${jointId} not drawn: ${ratio}:1 is outside ${MINIMUM_TAPER_RATIO}:1 to ${MAXIMUM_TAPER_RATIO}:1`,
          undefined,
          scope(
            'out_of_scope',
            'taper ratio',
            `${MINIMUM_TAPER_RATIO} to ${MAXIMUM_TAPER_RATIO} (§6.1.6.2's "at least 3 to 1"; longer is a transition piece)`,
            `${ratio}`
          )
        );
        runParts.set(thickId, { ...thick, part: { ...thick.part, notes: [...thick.part.notes, refused] } });
        continue;
      }
      // The code minimum keeps the key it always had, so no assembly drawn before is drawn again;
      // a declared datum keys on the thinner wall's bore too, which it is faired to.
      const key =
        `${thick.key}|taper:${end}:${weldedWidth(thin)}${ratio === MINIMUM_TAPER_RATIO ? '' : `:${ratio}`}` +
        (datum === undefined ? '' : `:${datum}:${thin.insideDiameter}`);
      // Undeclared, the bores matched to within the tolerance and the thicker part's own is kept.
      const bore = datum === undefined ? thick.part[end]!.insideDiameter / 2 : thin.insideDiameter / 2;
      const tapered = this.remember(this.runCache, key, () =>
        taper(this.kernel, thick.part, end, bore, weldedWidth(thin), ratio)
      );
      // Tapered, the part is no longer what its builder makes thicker: nothing is laid on it.
      if (tapered) {
        runParts.set(thickId, { ...thick, part: tapered, key, thicken: undefined });
        continue;
      }
      // The thicker end cannot be cut — a cone, whose end face is t / cos α wide, or a knuckle or
      // a flare that leaves its cylinder at the very end — so the transition is weld metal built up
      // on the thinner part instead, §4.2.5.2.c.4 (user decision, 2026-11-20): nothing is removed
      // from either wall, and the faces agree in the joint plane.
      const thickEnd = thick.part[end]!;
      const builtKey =
        `${thinPart.key}|buildup:${thinEnd}:${thickEnd.insideDiameter}:${thickEnd.outsideDiameter}` +
        (ratio === MINIMUM_TAPER_RATIO ? '' : `:${ratio}`);
      const built = this.remember(this.runCache, builtKey, () =>
        buildUp(this.kernel, thinPart.part, thinEnd, thickEnd.insideDiameter / 2, thickEnd.outsideDiameter / 2, ratio)
      );
      if (built) {
        runParts.set(thinId, { ...thinPart, part: built, key: builtKey, thicken: undefined });
      }
    }

    // ---------------------------------------------------------------- mounted parts
    const openingsByHost = new Map<string, HostOpening[]>();
    const unplacedOnHost = new Map<string, number>();

    for (const component of definition.components) {
      if (component.hostId === null || ANALYSIS_KINDS.has(component.kind)) continue;

      const hostComponent = byId.get(component.hostId);
      const host = runParts.get(component.hostId);
      if (!hostComponent) {
        results.set(
          component.id,
          failed(
            component,
            new AnchorError(component, 'its host is not in the assembly', scope('mismatch', 'host', 'a part of this assembly', component.hostId))
          )
        );
        continue;
      }
      if (!host) {
        results.set(component.id, {
          ...notDrawn(component),
          message: `${component.name}: ${hostComponent.name} is not drawn, so nothing is drawn on it`,
          scope: scope('out_of_scope', 'host', 'a drawn part', `${hostComponent.name}, not drawn`),
        });
        continue;
      }
      if (!host.part.host) {
        results.set(component.id, {
          ...notDrawn(component),
          transform: host.transform,
          message: `${component.name}: nothing is drawn on a ${hostComponent.kind.replace(/_/g, ' ')} yet`,
          // Placement is an offset along an axis and an angle round it: a body that is not of
          // revolution offers neither.
          scope: scope('out_of_scope', 'host', 'a host with a placement surface (a body of revolution)', hostComponent.kind),
        });
        continue;
      }

      const builder = MOUNTED_BUILDERS[component.kind];
      if (!builder) {
        results.set(component.id, { ...notDrawn(component), transform: host.transform });
        continue;
      }

      const tangentLines = tangentLinesOf(component.hostId, host.part, host.transform, run, runParts);
      // Only a bundle reads it, and only a bundle's key carries it: every other part keeps its own.
      const tubesheetEnds =
        component.kind === Kind.TUBE_BUNDLE ? tubesheetEndsOf(component.hostId, host.transform, run) : undefined;
      const stated = definition.placements[component.id];
      let placement = stated ?? this.defaultPlacement(host.part.host, unplacedOnHost, component, tangentLines);
      const hostSurface = host.part.host;
      // A host turned over mirrors y, so the azimuth is mirrored on the way in.
      const localOf = (p: Placement): Placement => (host.transform.flipped ? { ...p, azimuth: -p.azimuth } : p);
      const joint = jointBetween(definition, component.id, component.hostId);
      const corner =
        (joint?.outsideCornerRadius ?? 0) > 0 || (joint?.insideCornerRadius ?? 0) > 0
          ? { outside: joint?.outsideCornerRadius ?? 0, inside: joint?.insideCornerRadius ?? 0 }
          : undefined;
      const buildAt = (p: Placement) => {
        const at = localOf(p);
        const key = stableStringify({
          kind: component.kind,
          dimensions: component.dimensions,
          placement: at,
          host: host.key,
          tangentLines,
          // A sharp corner keeps the key it always had.
          ...(corner ? { corner } : {}),
          ...(tubesheetEnds ? { tubesheetEnds } : {}),
        });
        const part = this.remember(this.mountedCache, key, () =>
          builder(component, {
            kernel: this.kernel,
            host: hostComponent,
            hostSurface,
            placement: at,
            tangentLines,
            ...(tubesheetEnds ? { tubesheetEnds } : {}),
            hostSolid: host.part.solid,
            thickenedHost: host.thicken,
            ...(corner ? { corner } : {}),
          })
        );
        return { part, key, local: at };
      };

      let built: ReturnType<typeof buildAt>;
      try {
        try {
          built = buildAt(placement);
        } catch (error) {
          // A default position is a guess: one the part does not fit at is retried in the
          // middle of the host. A stated one that does not fit is the user's to hear about.
          if (stated || !(error instanceof AnchorError)) throw error;
          placement = { ...placement, axialOffset: hostSurface.defaultOffset };
          built = buildAt(placement);
        }
      } catch (error) {
        results.set(
          component.id,
          error instanceof NotDrawnError
            ? { ...notDrawn(component), message: error.message, scope: error.scope, transform: host.transform, placement }
            : { ...failed(component, error), transform: host.transform, placement }
        );
        continue;
      }
      const { part: mounted, key } = built;
      // A part whose own dimensions decide where it stands reports that, not its placement.
      const local = mounted.anchorOffset === undefined ? built.local : { ...built.local, axialOffset: mounted.anchorOffset };
      if (mounted.anchorOffset !== undefined) placement = { ...placement, axialOffset: mounted.anchorOffset };

      if (mounted.opening) {
        const list = openingsByHost.get(component.hostId) ?? [];
        list.push({
          opening: {
            componentId: component.id,
            name: component.name,
            frame: mounted.opening.frame,
            radius: mounted.opening.radius,
            ...(mounted.opening.insideRadius !== undefined ? { insideRadius: mounted.opening.insideRadius } : {}),
            ...(mounted.opening.taper !== undefined ? { taper: mounted.opening.taper } : {}),
            depth: mounted.opening.depth,
            sideOf: host.part.host.sideOf,
          },
          tool: mounted.opening.tool,
          key,
          ...(mounted.hostAddition ? { addition: mounted.hostAddition } : {}),
        });
        openingsByHost.set(component.hostId, list);
      }

      results.set(component.id, {
        componentId: component.id,
        name: component.name,
        kind: component.kind,
        hostId: component.hostId,
        status: 'drawn',
        transform: host.transform,
        solids: mounted.solids,
        copies: mounted.copies,
        landmarks: [],
        openings: [],
        mount: mounted.opening?.frame ?? host.part.host.frameAt(local.axialOffset, local.azimuth),
        placement,
        localPlacement: local,
        footprint: mounted.footprint,
        neck: mounted.neck,
        attachment: mounted.attachment,
        ...(mounted.butt ? { butt: mounted.butt } : {}),
        ...(mounted.standsAt !== undefined ? { standsAt: mounted.standsAt } : {}),
        ...(mounted.restsOn ? { restsOn: mounted.restsOn } : {}),
        ...(mounted.bundle ? { bundle: mounted.bundle } : {}),
        ...(mounted.baffles ? { baffles: mounted.baffles } : {}),
        ...(mounted.fluid ? { fluid: mounted.fluid } : {}),
        notes: stated
          ? mounted.notes
          : [
              ...mounted.notes,
              note(
                'Not placed yet — drawn at a default position',
                undefined,
                scope('assumed', 'placement', 'stated', `not stated — drawn at ${Number(placement.axialOffset.toPrecision(5))} mm, ${Number(placement.azimuth.toPrecision(4))}°`)
              ),
            ],
      });
    }

    // ---------------------------------------------------------------- one seam per run
    // A revolved wall's seam is where its profile was swept from, azimuth 0. An opening there
    // straddles it and leaves a stub of seam ending on whatever crosses the wall next — a baffle's
    // plane in a fluid domain — which no swept mesh can take. Turned about its own axis, a body of
    // revolution is the same solid with its seam elsewhere. But a run's walls share cylinders — a
    // head's straight flange is the course's surface carried on — and a mesher that fuses them
    // needs ONE seam all round (TRESCA MESH, 2026-11-25: a course turned to 135° beside heads
    // left at 0 failed the whole-vessel partition). So every revolved wall along one axis takes
    // one azimuth, mid-way across the widest gap between ALL their openings. A part turned over
    // sees the run's azimuths mirrored, so it is turned the other way. After a pipe bend the
    // axis changes, and the parts standing on that outlet are a run of their own.
    // Only where asked for: see `BuildOptions.seams`.
    const runSeam = new Map<string, number>();
    if (options.seams === 'clear_of_openings') {
      const groups = new Map<RunFrame | null, string[]>();
      for (const component of run) {
        const entry = runParts.get(component.id);
        if (!entry || !REVOLVED.has(component.kind)) continue;
        const group = entry.transform.turn ?? null;
        groups.set(group, [...(groups.get(group) ?? []), component.id]);
      }
      for (const ids of groups.values()) {
        const openings = ids.flatMap((id) => {
          const flipped = runParts.get(id)!.transform.flipped;
          return (openingsByHost.get(id) ?? []).map(({ opening }) => {
            const [x, y, z] = opening.frame.origin;
            return { origin: (flipped ? [x, -y, z] : [x, y, z]) as Vec3, radius: opening.radius };
          });
        });
        const seam = seamAzimuth(openings);
        if (Math.abs(seam) <= 1e-9) continue;
        for (const id of ids) runSeam.set(id, runParts.get(id)!.transform.flipped ? (360 - seam) % 360 : seam);
      }
    }

    // ---------------------------------------------------------------- hosts, pierced
    run.forEach((component, index) => {
      const entry = runParts.get(component.id);
      if (!entry) return;

      const openings = this.clearOfEachOther(component, entry, openingsByHost.get(component.id) ?? [], byId, results).sort(
        (a, b) => (a.key < b.key ? -1 : 1)
      );
      const notes = [...entry.part.notes];
      let solid = entry.part.solid;
      let status: PartStatus = 'drawn';
      let message: string | undefined;
      let failure: Scope | undefined;
      // The run's seam, above: on every revolved wall along this axis, pierced or not.
      const seam = runSeam.get(component.id) ?? 0;
      const turned = (): Solid =>
        seam === 0 ? entry.part.solid : this.remember(this.piercedCache, `${entry.key}|seam:${seam}`, () => this.kernel.rotateZ(entry.part.solid, seam));
      if (openings.length === 0) solid = turned();

      if (openings.length > 0) {
        // The seam is in the key: it is the run's, so the same host and openings can be turned
        // differently in another vessel.
        const key = stableStringify({ host: entry.key, openings: openings.map((o) => o.key), ...(seam === 0 ? {} : { seam }) });
        try {
          const wall = turned();
          solid = this.remember(this.piercedCache, key, () => this.kernel.cut(wall, openings.map((o) => o.tool)));
        } catch (error) {
          status = 'failed';
          message = `The openings could not be cut: ${errorMessage(error)}`;
          failure = scope('out_of_scope', 'openings', 'cut by the kernel', `${openings.length} failed: ${errorMessage(error)}`);
        }
      }

      results.set(component.id, {
        componentId: component.id,
        name: component.name,
        kind: component.kind,
        hostId: null,
        status,
        message,
        ...(failure ? { scope: failure } : {}),
        transform: entry.transform,
        // What a mounted part gives back to its host (a nozzle's rounded corner) comes last, so the
        // repeats in `copies`, parallel to the part's own solids, keep their places.
        solids: [
          solid,
          ...(entry.part.extraSolids ?? []),
          ...openings.flatMap((o) => (o.addition ? [o.addition] : [])),
        ],
        copies: entry.part.copies,
        landmarks: nameJunctions(component, entry.part.landmarks, entry.transform, run[index - 1], run[index + 1]),
        ...(entry.part.planes ? { planes: entry.part.planes } : {}),
        openings: openings.map((o) => o.opening),
        hostOffsetRange: entry.part.host?.offsetRange,
        hostAnchor: entry.part.host?.anchor,
        hostSurface: entry.part.host,
        junctions: { lower: entry.part.lower, upper: entry.part.upper },
        ...(Math.abs(seam) > 1e-9 ? { seamAzimuth: seam } : {}),
        ...(entry.part.outlet
          ? { outlet: { flipped: false, dz: 0, turn: outletFrame(entry.part, entry.transform)! } }
          : {}),
        meridian: entry.part.meridian,
        ...(entry.part.centres ? { centres: entry.part.centres } : {}),
        tangentLine: entry.part.tangentLine,
        ...(entry.part.meridianStart !== undefined ? { meridianStart: entry.part.meridianStart } : {}),
        ...(entry.part.crotch ? { crotch: entry.part.crotch } : {}),
        ...(entry.part.carriedTangentLine ? { carriedTangentLine: entry.part.carriedTangentLine } : {}),
        idealisations: entry.part.idealisations,
        ...(entry.part.fluid ? { fluid: entry.part.fluid } : {}),
        notes,
      });
    });

    const parts = definition.components.map(
      (component) => results.get(component.id) ?? failed(component, new Error('was not built'))
    );
    return { parts: drilledToBundles(parts) };
  }

  /**
   * Where an unplaced part is drawn until someone places it.
   *
   * Supports go where they belong: a skirt from the course's lower end, saddles `a` from
   * either end in turn, at the bottom of a horizontal vessel. Everything else is spread over
   * the host on a golden-angle sequence, so that parts nobody has placed yet do not land on
   * top of each other.
   */
  private defaultPlacement(
    host: HostSurface,
    counter: Map<string, number>,
    component: ComponentDefinition,
    tangentLines: readonly [number, number] | undefined
  ): Placement {
    const [low, high] = host.offsetRange;
    const hostId = component.hostId as string;

    if (component.kind === Kind.SKIRT_SUPPORT) {
      // On a head the skirt's own diameter says where it meets the knuckle; the offset is unused.
      return { anchor: host.anchor, axialOffset: host.anchor === 'head_crown' ? 0 : low, azimuth: 0 };
    }
    if (component.kind === Kind.HALF_PIPE_JACKET) {
      return { anchor: 'shell_side', axialOffset: host.defaultOffset, azimuth: 0 };
    }
    if (component.kind === Kind.SADDLE_SUPPORT) {
      const key = `${hostId}/saddles`;
      const index = counter.get(key) ?? 0;
      counter.set(key, index + 1);
      // §4.15.3's a runs from the head's tangent line, past its straight flange.
      const [first, last] = tangentLines ?? [low, high];
      const distance = component.dimensions[Sym.SADDLE_DISTANCE] ?? 0.2 * (high - low);
      return {
        anchor: 'shell_side',
        axialOffset: Math.min(high, Math.max(low, index % 2 === 0 ? first + distance : last - distance)),
        azimuth: 0,
      };
    }

    const index = counter.get(hostId) ?? 0;
    counter.set(hostId, index + 1);
    const spread = (0.5 + index * 0.618034) % 1;
    // A support ring stands on the ground, which is azimuth 0, as a saddle's is.
    const azimuth = component.kind === Kind.RING_SUPPORT ? 0 : (index * 137.5) % 360;
    if (host.anchor === 'head_crown') {
      return { anchor: 'head_crown', axialOffset: index === 0 ? 0 : spread * 0.6 * high, azimuth };
    }
    return { anchor: 'shell_side', axialOffset: low + (0.2 + 0.6 * spread) * (high - low), azimuth };
  }

  /**
   * The openings of one host that keep {@link OPENING_CLEARANCE} of metal between them. Two holes
   * whose edges meet, or nearly do, leave one outline touching the other at a point: the same
   * defect as an edge on the host's boundary (see `requireClearOfBoundary`), and refused the same
   * way, never nudged. Measured on the metal each hole removes — the host's wall where its tool
   * cuts it — so a gap is metal, whatever the angle the necks meet the wall at. Of a pair, the
   * part stated later in the definition is the one refused, and the rest are still cut.
   */
  private clearOfEachOther(
    host: ComponentDefinition,
    entry: { readonly part: RunPart; readonly key: string },
    openings: readonly HostOpening[],
    byId: ReadonlyMap<string, ComponentDefinition>,
    results: Map<string, BuiltPart>
  ): HostOpening[] {
    if (openings.length < 2) return [...openings];
    const order = (o: HostOpening) => [...byId.keys()].indexOf(o.opening.componentId);
    const plugs = new Map<HostOpening, { solid: Solid; bounds: Bounds } | null>();
    const plugOf = (o: HostOpening) => {
      if (!plugs.has(o)) {
        let plug: { solid: Solid; bounds: Bounds } | null = null;
        try {
          const solid = this.remember(this.piercedCache, `${entry.key}|plug|${o.key}`, () => this.kernel.intersect(entry.part.solid, o.tool));
          plug = { solid, bounds: this.kernel.bounds(solid) };
        } catch {
          // Nothing of the wall in the tool's way: nothing to touch either. The cut decides.
        }
        plugs.set(o, plug);
      }
      return plugs.get(o)!;
    };
    const kept: HostOpening[] = [];
    for (const o of [...openings].sort((a, b) => order(a) - order(b))) {
      const own = plugOf(o);
      const clash = own
        ? kept
            .map((k) => ({ k, plug: plugOf(k) }))
            .filter(({ plug }) => plug && boxGap(own.bounds, plug.bounds) < OPENING_CLEARANCE)
            .map(({ k, plug }) => ({ k, gap: this.kernel.distance(own.solid, plug!.solid) }))
            .find(({ gap }) => gap < OPENING_CLEARANCE - 1e-9)
        : undefined;
      if (!clash) {
        kept.push(o);
        continue;
      }
      const component = byId.get(o.opening.componentId)!;
      const other = clash.k.opening.name;
      const touching = clash.gap < 1e-6;
      const error = new AnchorError(
        component,
        touching
          ? `its opening meets ${other}'s on ${host.name}: the two holes touch or run into each other — move them at least ${mm(OPENING_CLEARANCE)} apart, or make them one opening`
          : `its opening's edge is ${mm(clash.gap)} from ${other}'s on ${host.name}: tangent, which leaves one hole's outline touching the other's — move them at least ${mm(OPENING_CLEARANCE - clash.gap)} further apart`,
        scope('out_of_scope', `opening edge to ${other}'s opening on ${host.name}`, `≥ ${mm(OPENING_CLEARANCE)}, clear of it`, mm(clash.gap))
      );
      const built = results.get(component.id);
      results.set(component.id, {
        ...failed(component, error),
        ...(built ? { transform: built.transform, placement: built.placement } : {}),
      });
    }
    return kept;
  }

  private remember<T>(cache: Map<string, T>, key: string, make: () => T): T {
    const hit = cache.get(key);
    if (hit !== undefined) {
      // Re-insert so the map's order stays least-recently-used first.
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    const made = make();
    cache.set(key, made);
    while (cache.size > this.cacheLimit) {
      cache.delete(cache.keys().next().value as string);
    }
    return made;
  }
}

/**
 * Names the circles where two parts meet after the neighbour: "Tangent line, head-to-shell
 * junction with Top head (inside)".
 */
function nameJunctions(
  component: ComponentDefinition,
  landmarks: readonly Landmark[],
  transform: PartTransform,
  below: ComponentDefinition | undefined,
  above: ComponentDefinition | undefined
): Landmark[] {
  return landmarks.map((landmark) => {
    if (!landmark.junction) return landmark;
    const facesDown = transform.flipped ? landmark.junction === 'upper' : landmark.junction === 'lower';
    const neighbour = facesDown ? below : above;
    if (!neighbour) return landmark;

    const side = landmark.key.endsWith('outside') ? ' (outside)' : landmark.key.endsWith('inside') ? ' (inside)' : '';
    const headInvolved = CLOSURE_OR_FLAT.has(component.kind) || CLOSURE_OR_FLAT.has(neighbour.kind);
    const onFlange = landmark.role.startsWith('Straight flange');
    const role = headInvolved
      ? `${onFlange ? 'Straight flange end' : 'Tangent line'}, head-to-shell junction with ${neighbour.name}`
      : component.kind.endsWith('_flange') || neighbour.kind.endsWith('_flange')
        ? `Flange joint with ${neighbour.name}`
        : `Circumferential seam with ${neighbour.name}`;
    return { ...landmark, role: `${role}${side}` };
  });
}

/**
 * Where the head tangent lines nearest a course stand, in its own offset: past each end by the
 * straight flange of a formed head there, at the end itself otherwise. Undefined for a host that
 * is not a course.
 */
function tangentLinesOf(
  hostId: string,
  host: RunPart,
  transform: PartTransform,
  run: readonly ComponentDefinition[],
  runParts: ReadonlyMap<string, { part: RunPart }>
): readonly [number, number] | undefined {
  if (host.host?.anchor !== 'shell_side') return undefined;
  const [low, high] = host.host.offsetRange;
  const index = run.findIndex((c) => c.id === hostId);
  // A course turned over meets the part above it at its own low end.
  const atLow = transform.flipped ? run[index + 1] : run[index - 1];
  const atHigh = transform.flipped ? run[index - 1] : run[index + 1];
  const flange = (c: ComponentDefinition | undefined) => (c ? runParts.get(c.id)?.part.tangentLine ?? 0 : 0);
  return [low - flange(atLow), high + flange(atHigh)];
}

/**
 * Which ends of a course a tubesheet is welded to, in the course's own frame: where a bundle on
 * it starts. A course turned over meets the part above it at its own low end.
 */
function tubesheetEndsOf(
  hostId: string,
  transform: PartTransform,
  run: readonly ComponentDefinition[]
): { readonly low: boolean; readonly high: boolean } {
  const index = run.findIndex((c) => c.id === hostId);
  if (index < 0) return { low: false, high: false };
  const atLow = transform.flipped ? run[index + 1] : run[index - 1];
  const atHigh = transform.flipped ? run[index - 1] : run[index + 1];
  const sheet = (c: ComponentDefinition | undefined) => c !== undefined && TUBESHEET_KINDS.has(c.kind);
  return { low: sheet(atLow), high: sheet(atHigh) };
}

/** The opening a part presents: its inside diameter, or a flange's bore. */
/**
 * The end of a run part that faces up or down the assembly, in the part's own frame: `lower` at
 * z = 0, `upper` at its height. Turned over, a part presents its lower end upwards.
 */
function facing(
  part: RunPart,
  transform: PartTransform,
  direction: 'up' | 'down'
): { junction: Junction; end: 'lower' | 'upper' } | null {
  const end = (direction === 'up') !== transform.flipped ? 'upper' : 'lower';
  const junction = part[end];
  return junction ? { junction, end } : null;
}

/** A run joint's parameters stated on the two parts it joins, in either order. */
function jointBetween(definition: AssemblyDefinition, a: string, b: string): JointParameters | undefined {
  return definition.joints?.[`${a}~${b}`] ?? definition.joints?.[`${b}~${a}`];
}

/**
 * What a run joint welds: the width of the end's face in the joint plane, from its bore to its outside.
 * A cylinder's is its wall thickness; a cone's end, cut square to the axis, is t / cos α wide where its
 * wall is t thick. Read as `wall.thickness`, a cylinder of t / cos α under a sharp cone (§4.3.11, which
 * meets its cylinders on one mean radius) was tapered down to the cone's t at the weld and left a notch
 * of t (1 / cos α − 1) under the cone's end — 3.09 × 9.28 mm at 30°, where the meshing session's wave 3
 * found 264 inverted cells.
 */
function weldedWidth(j: Junction): number {
  return (j.outsideDiameter - j.insideDiameter) / 2;
}

/**
 * Whether a taper can reconcile two ends: welded walls of unequal thickness, the thinner lying
 * within the thicker's. A face is bolted, not welded. Undeclared, the bores must match — inside
 * flush, as every joint was drawn before a datum could be declared; with a declared datum the
 * thinner wall may sit anywhere inside the thicker one, outside flush and mid-wall included.
 */
function taperable(a: Junction, b: Junction, datumDeclared: boolean): boolean {
  if (a.face || b.face || a.wall.surface.kind === 'plane' || b.wall.surface.kind === 'plane') return false;
  const tolerance = Math.max(1e-3 * Math.max(a.insideDiameter, b.insideDiameter), 1e-6);
  if (!(Math.abs(weldedWidth(a) - weldedWidth(b)) > 1e-6)) return false;
  if (!datumDeclared) return Math.abs(a.insideDiameter - b.insideDiameter) <= tolerance;
  const [thick, thin] = weldedWidth(a) > weldedWidth(b) ? [a, b] : [b, a];
  return (
    thin.insideDiameter >= thick.insideDiameter - tolerance && thin.outsideDiameter <= thick.outsideDiameter + tolerance
  );
}

/**
 * The part with its end tapered down to the thinner wall at the weld — `[inside, inside +
 * thickness]` — on whichever side it steps: a cone from the thinner wall's surface at the end to
 * the part's own `ratio` × that side's step in. Inside flush is the step outside, outside flush the
 * step inside, mid-wall half on each. Null where the end is not a cylinder for that length — a
 * head whose straight flange is shorter than the taper would need it cut into its knuckle — and
 * the step is then left, and reported.
 */
function taper(
  kernel: GeometryKernel,
  part: RunPart,
  end: 'lower' | 'upper',
  inside: number,
  thickness: number,
  ratio: number
): RunPart | null {
  const junction = part[end]!;
  if (junction.wall.surface.kind !== 'cylinder') return null;
  const ownInside = junction.insideDiameter / 2;
  const ownOutside = junction.outsideDiameter / 2;
  const thin = inside + thickness;
  const outer = Math.max(0, ownOutside - thin);
  const inner = Math.max(0, inside - ownInside);
  const length = ratio * Math.max(outer, inner);
  const z = end === 'lower' ? 0 : part.height;
  const into = end === 'lower' ? 1 : -1;
  // The cylinder the end belongs to: up to the tangent line for a head, the whole of a course.
  const straight =
    junction.straightLength ??
    (end === 'lower' ? (part.tangentLine ?? part.height) : part.height - (part.tangentLine ?? 0));
  if (length > straight + 1e-9) return null;

  const tools = [];
  // Run past both ends, so a tool never grazes a face of the part.
  if (outer > 1e-9) {
    const margin = Math.max(1, outer);
    tools.push(
      kernel.revolve({
        start: [thin, z - into * margin],
        steps: [
          { kind: 'line', to: [thin, z] },
          { kind: 'line', to: [ownOutside + margin, z + into * ratio * (outer + margin)] },
          { kind: 'line', to: [ownOutside + 2 * margin, z + into * ratio * (outer + margin)] },
          { kind: 'line', to: [ownOutside + 2 * margin, z - into * margin] },
        ],
      })
    );
  }
  if (inner > 1e-9) {
    const margin = Math.min(Math.max(1, inner), ownInside / 4);
    const floor = Math.max(0, ownInside - 2 * margin);
    tools.push(
      kernel.revolve({
        start: [inside, z - into * margin],
        steps: [
          { kind: 'line', to: [inside, z] },
          { kind: 'line', to: [ownInside - margin, z + into * ratio * (inner + margin)] },
          { kind: 'line', to: [floor, z + into * ratio * (inner + margin)] },
          { kind: 'line', to: [floor, z - into * margin] },
        ],
      })
    );
  }

  const keyOutside = `${end}-outside`;
  const keyInside = `${end}-inside`;
  const sides = outer > 1e-9 && inner > 1e-9 ? 'both sides' : inner > 1e-9 ? 'inside' : 'outside';
  return {
    ...part,
    solid: kernel.cut(part.solid, tools),
    [end]: {
      ...junction,
      insideDiameter: 2 * inside,
      outsideDiameter: 2 * thin,
      // The thinner wall's mid-surface too: the weld joins two equal walls on one radius.
      wall: { ...junction.wall, surface: cylinderSurface(inside + thickness / 2), thickness },
    },
    landmarks: [
      ...part.landmarks.map((l) =>
        l.key === keyOutside ? { ...l, diameter: 2 * thin } : l.key === keyInside ? { ...l, diameter: 2 * inside } : l
      ),
      ...(outer > 1e-9
        ? [{ key: `${end}-taper`, z: z + into * ratio * outer, diameter: 2 * ownOutside, role: `${ratio}:1 taper to the thinner wall (outside)` }]
        : []),
      ...(inner > 1e-9
        ? [
            {
              key: `${end}-taper-inside`,
              z: z + into * ratio * inner,
              diameter: 2 * ownInside,
              role: `${ratio}:1 taper to the thinner wall (inside${sides === 'both sides' ? ', mid-wall' : ''})`,
            },
          ]
        : []),
    ],
  };
}

/**
 * The thinner part with weld metal built up on its end until its face is the thicker end's,
 * `[inside, outside]` in the joint plane — §4.2.5.2.c.4, "additional weld metal beyond what would
 * otherwise be the edge of the weld". A ring of triangular section on whichever side steps, its
 * slope `ratio`:1 along the axis, so the transition is the 3:1 taper the thicker end could not be
 * cut to: a cone's end face is t / cos α wide and a 3:1 line measured on the axis never comes back
 * out through its wall, and a knuckle or a flare leaves its cylinder at the very end. Nothing is
 * removed from either part. Null where the end is not a cylinder for the build-up's length, and
 * the step is then left, and reported.
 */
function buildUp(
  kernel: GeometryKernel,
  part: RunPart,
  end: 'lower' | 'upper',
  inside: number,
  outside: number,
  ratio: number
): RunPart | null {
  const junction = part[end]!;
  if (junction.wall.surface.kind !== 'cylinder') return null;
  const ownInside = junction.insideDiameter / 2;
  const ownOutside = junction.outsideDiameter / 2;
  const outer = Math.max(0, outside - ownOutside);
  const inner = Math.max(0, ownInside - inside);
  if (!(outer > 1e-9 || inner > 1e-9)) return null;
  const length = ratio * Math.max(outer, inner);
  const z = end === 'lower' ? 0 : part.height;
  const into = end === 'lower' ? 1 : -1;
  const straight =
    junction.straightLength ??
    (end === 'lower' ? (part.tangentLine ?? part.height) : part.height - (part.tangentLine ?? 0));
  if (length > straight + 1e-9) return null;

  // Each ring reaches a little into the wall it is laid on, so the fuse joins two overlapping
  // solids rather than two that only touch.
  const overlap = Math.min(1, (ownOutside - ownInside) / 4);
  let solid = part.solid;
  if (outer > 1e-9) {
    solid = kernel.fuse(
      solid,
      kernel.revolve({
        start: [ownOutside - overlap, z],
        steps: [
          { kind: 'line', to: [outside, z] },
          { kind: 'line', to: [ownOutside, z + into * ratio * outer] },
          { kind: 'line', to: [ownOutside - overlap, z + into * ratio * outer] },
        ],
      })
    );
  }
  if (inner > 1e-9) {
    solid = kernel.fuse(
      solid,
      kernel.revolve({
        start: [ownInside + overlap, z],
        steps: [
          { kind: 'line', to: [inside, z] },
          { kind: 'line', to: [ownInside, z + into * ratio * inner] },
          { kind: 'line', to: [ownInside + overlap, z + into * ratio * inner] },
        ],
      })
    );
  }

  const keyOutside = `${end}-outside`;
  const keyInside = `${end}-inside`;
  const width = outside - inside;
  return {
    ...part,
    solid,
    [end]: {
      ...junction,
      insideDiameter: 2 * inside,
      outsideDiameter: 2 * outside,
      // The face is now the thicker end's, and so is the mid-surface the weld joins on.
      wall: { ...junction.wall, surface: cylinderSurface(inside + width / 2), thickness: width },
    },
    landmarks: [
      ...part.landmarks.map((l) =>
        l.key === keyOutside ? { ...l, diameter: 2 * outside } : l.key === keyInside ? { ...l, diameter: 2 * inside } : l
      ),
      ...(outer > 1e-9
        ? [{ key: `${end}-buildup`, z: z + into * ratio * outer, diameter: 2 * ownOutside, role: `${ratio}:1 weld metal build-up to the thicker end (outside), §4.2.5.2.c.4` }]
        : []),
      ...(inner > 1e-9
        ? [{ key: `${end}-buildup-inside`, z: z + into * ratio * inner, diameter: 2 * ownInside, role: `${ratio}:1 weld metal build-up to the thicker end (inside), §4.2.5.2.c.4` }]
        : []),
    ],
  };
}

function insideDiameterOf(component: ComponentDefinition | undefined): number | undefined {
  if (!component) return undefined;
  const pipe = component.dimensions[Sym.PIPE_OUTSIDE_DIAMETER];
  const wall = component.dimensions[Sym.THICKNESS];
  // A pipe is stated on its outside diameter, the dimension its code reads.
  if (pipe !== undefined && wall !== undefined) return pipe - 2 * wall;
  return component.dimensions[Sym.INSIDE_DIAMETER] ?? component.dimensions[Sym.FLANGE_BORE];
}

/** A transition ring stated as carrying its head's flange and knuckle to a seam. */
function carriesHead(component: ComponentDefinition | undefined): boolean {
  return (
    component?.kind === Kind.FORGED_TRANSITION_RING &&
    Number.isFinite(component.dimensions[Sym.HEAD_SEAM_DISTANCE]) &&
    Number.isFinite(component.dimensions[Sym.TANGENT_LINE_HEIGHT])
  );
}

/** A torispherical head's own shape, for the ring above it; undefined for anything else. */
function torisphereOf(component: ComponentDefinition | undefined): TorisphereShape | undefined {
  if (component?.kind !== Kind.TORISPHERICAL_HEAD) return undefined;
  const d = component.dimensions;
  const [insideDiameter, crownRadius, knuckleRadius, thickness] = [Sym.INSIDE_DIAMETER, Sym.CROWN_RADIUS, Sym.KNUCKLE_RADIUS, Sym.THICKNESS].map((s) => d[s]);
  if (![insideDiameter, crownRadius, knuckleRadius, thickness].every((v) => Number.isFinite(v) && v > 0)) return undefined;
  return { insideDiameter, crownRadius, knuckleRadius, thickness };
}

function outsideRadiusOf(component: ComponentDefinition | undefined): number | undefined {
  if (!component) return undefined;
  const pipe = component.dimensions[Sym.PIPE_OUTSIDE_DIAMETER];
  if (pipe !== undefined) return pipe / 2;
  const diameter = component.dimensions[Sym.INSIDE_DIAMETER];
  const thickness = component.dimensions[Sym.THICKNESS];
  return diameter !== undefined && thickness !== undefined ? diameter / 2 + thickness : undefined;
}

/** The parts of the axial run, bottom up: what stacks, analyses left out. */
export function runOrder(components: readonly ComponentDefinition[]): ComponentDefinition[] {
  return components
    .filter((c) => c.hostId === null && !ANALYSIS_KINDS.has(c.kind))
    .slice()
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
}

function analysis(component: ComponentDefinition): BuiltPart {
  return {
    ...notDrawn(component),
    status: 'analysis',
    message: `${component.name} is an analysis, not a part: there is nothing to draw`,
  };
}

function notDrawn(component: ComponentDefinition): BuiltPart {
  return {
    componentId: component.id,
    name: component.name,
    kind: component.kind,
    hostId: component.hostId,
    status: 'not_drawn',
    message: `A ${component.kind.replace(/_/g, ' ')} is not drawn by the modeller yet`,
    scope: scope('not_built', 'kind', 'a kind the modeller draws', component.kind),
    transform: IDENTITY,
    solids: [],
    landmarks: [],
    openings: [],
    notes: [],
  };
}

function failed(component: ComponentDefinition, error: unknown): BuiltPart {
  const named = error instanceof BuildError || error instanceof AnchorError;
  return {
    ...notDrawn(component),
    status: 'failed',
    message: named ? error.message : `${component.name} could not be built: ${errorMessage(error)}`,
    // A kernel exception is the entry failing inside its own range: no parameter to blame.
    scope: (named && error.scope) || scope('out_of_scope', 'geometry', 'built by the kernel', errorMessage(error)),
  };
}

/** An opening on its way into its host: what it is, the tool it is cut with, its cache key. */
interface HostOpening {
  readonly opening: Opening;
  readonly tool: Solid;
  readonly key: string;
  readonly addition?: Solid;
}

/** How far apart two boxes are: 0 where they touch or overlap. A lower bound on the solids' gap. */
function boxGap(a: Bounds, b: Bounds): number {
  const axis = (i: 0 | 1 | 2) => Math.max(0, a.min[i] - b.max[i], b.min[i] - a.max[i]);
  return Math.hypot(axis(0), axis(1), axis(2));
}

/**
 * Each plate drawn as an equivalent solid plate, its drilling read against its bundle: the plate
 * states the pattern and the bundle the pass lanes, so only here are the holes known. A plate
 * whose bundle clears lanes carries the count it is really drilled with, and the metal and the
 * fluid space its idealisation stands for shrink with it — every hole being the same hole.
 */
function drilledToBundles(parts: readonly BuiltPart[]): BuiltPart[] {
  const bundles = parts.filter((p) => p.bundle);
  return parts.map((part) => {
    const drilled = drilledHoles(part, bundles);
    if (!drilled || drilled.holes.length === drilled.pattern.length) return part;
    const share = drilled.holes.length / drilled.pattern.length;
    return {
      ...part,
      idealisations: part.idealisations?.map((i) =>
        i.kind !== 'equivalent_solid_plate'
          ? i
          : {
              ...i,
              data: { ...i.data, count: drilled.holes.length, patternCount: drilled.pattern.length, ...(drilled.bundle ? { lanesFrom: drilled.bundle.name } : {}) },
              ...(i.excessVolume !== undefined ? { excessVolume: i.excessVolume * share } : {}),
              ...(i.openVolume !== undefined ? { openVolume: i.openVolume * share } : {}),
            }
      ),
    };
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A point of a part's frame, in the assembly's. */
export function toAssembly(point: Vec3, transform: PartTransform): Vec3 {
  const local: Vec3 = transform.flipped
    ? [point[0], -point[1], transform.dz - point[2]]
    : [point[0], point[1], transform.dz + point[2]];
  return transform.turn ? plus(transform.turn.origin, times(transform.turn.matrix, local)) : local;
}

/** A direction of a part's frame, in the assembly's. */
export function toAssemblyVector(vector: Vec3, transform: PartTransform): Vec3 {
  const local: Vec3 = transform.flipped ? [vector[0], -vector[1], -vector[2]] : [vector[0], vector[1], vector[2]];
  return transform.turn ? times(transform.turn.matrix, local) : local;
}

/** A solid of a part's frame, moved into the assembly's. */
export function solidToAssembly(kernel: GeometryKernel, solid: Solid, transform: PartTransform): Solid {
  const turned = transform.flipped ? kernel.flip(solid) : solid;
  const raised = transform.dz === 0 ? turned : kernel.translate(turned, [0, 0, transform.dz]);
  if (!transform.turn) return raised;
  const { axis, degrees } = axisAngle(transform.turn.matrix);
  const rotated = degrees === 0 ? raised : kernel.rotate(raised, degrees, axis);
  const [x, y, z] = transform.turn.origin;
  return x === 0 && y === 0 && z === 0 ? rotated : kernel.translate(rotated, transform.turn.origin);
}

/**
 * The frame a run part's `upper` end stands in, in the assembly's: for a part that turns the run,
 * its outlet carried by the part's own transform; for any other, null — its upper end is on the
 * axis it stands on. What follows the part is placed in this frame, at `dz` from its origin.
 */
export function outletFrame(part: Pick<RunPart, 'outlet'>, transform: PartTransform): RunFrame | null {
  if (!part.outlet) return null;
  const flip: Mat3 = transform.flipped
    ? [
        [1, 0, 0],
        [0, -1, 0],
        [0, 0, -1],
      ]
    : IDENTITY_MATRIX;
  const placed = transform.turn ? product(transform.turn.matrix, flip) : flip;
  return { origin: toAssembly(part.outlet.origin, transform), matrix: product(placed, part.outlet.matrix) };
}

const IDENTITY_MATRIX: Mat3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const times = (m: Mat3, v: Vec3): Vec3 => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];
function product(a: Mat3, b: Mat3): Mat3 {
  const row = (i: number): Vec3 => [0, 1, 2].map((j) => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j]) as unknown as Vec3;
  return [row(0), row(1), row(2)];
}

/** A rotation matrix as the axis and angle the kernel turns a solid by (right-handed, degrees). */
function axisAngle(m: Mat3): { axis: Vec3; degrees: number } {
  const cos = Math.min(1, Math.max(-1, (m[0][0] + m[1][1] + m[2][2] - 1) / 2));
  const angle = Math.acos(cos);
  if (angle < 1e-12) return { axis: [0, 0, 1], degrees: 0 };
  if (Math.PI - angle > 1e-6) {
    const axis: Vec3 = [m[2][1] - m[1][2], m[0][2] - m[2][0], m[1][0] - m[0][1]];
    const n = Math.hypot(...axis);
    return { axis: [axis[0] / n, axis[1] / n, axis[2] / n], degrees: (angle * 180) / Math.PI };
  }
  // A half turn: M = 2·n·nᵀ − I, so the axis is the largest column of (M + I)/2.
  const k = [0, 1, 2].reduce((best, i) => (m[i][i] > m[best][best] ? i : best), 0);
  const column: Vec3 = [(m[0][k] + (k === 0 ? 1 : 0)) / 2, (m[1][k] + (k === 1 ? 1 : 0)) / 2, (m[2][k] + (k === 2 ? 1 : 0)) / 2];
  const n = Math.hypot(...column);
  return { axis: [column[0] / n, column[1] / n, column[2] / n], degrees: 180 };
}

/** The box around every drawn solid, in the assembly's frame. */
export function assemblyBounds(model: AssemblyModel, kernel: GeometryKernel): Bounds | null {
  let min: [number, number, number] = [Infinity, Infinity, Infinity];
  let max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const part of model.parts) {
    part.solids.forEach((solid, index) => {
      const local = kernel.bounds(solid);
      const offsets: readonly Vec3[] = [[0, 0, 0], ...(part.copies?.[index] ?? [])];
      for (const offset of offsets) {
        for (const corner of [local.min, local.max]) {
          const moved: Vec3 = [corner[0] + offset[0], corner[1] + offset[1], corner[2] + offset[2]];
          const p = toAssembly(moved, part.transform);
          min = [Math.min(min[0], p[0]), Math.min(min[1], p[1]), Math.min(min[2], p[2])];
          max = [Math.max(max[0], p[0]), Math.max(max[1], p[1]), Math.max(max[2], p[2])];
        }
      }
    });
  }
  return Number.isFinite(min[0]) ? { min, max } : null;
}

/**
 * Chordal tolerance of the tessellation, relative to the size of the model: a value tuned for a
 * 32 mm part facets a 5 m shell, and one tuned for the shell drowns the part in triangles.
 */
export function tessellationTolerance(bounds: Bounds | null, refinement = 1): number {
  if (!bounds) return 1;
  const diagonal = Math.hypot(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2]
  );
  return Math.max(0.01, (diagonal * 2e-4) / refinement);
}
