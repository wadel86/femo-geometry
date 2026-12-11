// Builders for the parts of the axial run: courses, heads, flat ends, flanges.
//
// Every one works in the part's own frame: the vessel axis is Z, the part's lower junction sits
// at z = 0 and it extends upwards. A head is built crown up, tangent line at z = 0; the assembly
// turns it over when it closes the bottom of the run.
import {
  BuildError,
  NotDrawnError,
  Sym,
  analysisNote,
  assumedNote,
  notBuiltNote,
  note,
  optionalDimension,
  representedNote,
  requireDimension,
  scope,
  signedDimension,
  type ComponentDefinition,
  type Note,
} from '../definition.ts';
import type { Point2, Profile, ProfileStep, Vec3 } from '../kernel/GeometryKernel.ts';
import {
  dishedCoverTypeB,
  dishedCoverTypeC,
  dishedCoverTypeD,
  quickActuatingClosure,
  sphericallyDishedCover,
  stayedSurface,
} from './covers.ts';
import { clampedConnection } from './clamps.ts';
import { CONVOLUTED_BUILDERS } from './convoluted.ts';
import { eccentricConicalShell, offsetConicalShell } from './eccentric.ts';
import { TUBESHEET_BUILDERS } from './exchangers.ts';
import { forgedTransitionRing } from './transitionRing.ts';
import { TANK_BUILDERS } from './tanks.ts';
import { dividingPlates, obroundVessel, octagonalVessel, rectangularVessel } from './special.ts';
import type {
  CourseShape,
  HostFrame,
  HostSurface,
  Junction,
  Landmark,
  RunBuilder,
  RunContext,
  WallAt,
  WallSurface,
} from './types.ts';
import { PLANE, cylinderSurface, sphereSurface } from './walls.ts';
import { radialPlate } from './placing.ts';
import { ellipseOffset, fitBezier } from './bezierFit.ts';

const DEG = Math.PI / 180;

const line = (r: number, z: number): ProfileStep => ({ kind: 'line', to: [r, z] });

const arc = (to: Point2, through: Point2): ProfileStep => ({ kind: 'arc', to, through });

const mm = (value: number): string => `${Number(value.toPrecision(5))} mm`;

const DOWN: Point2 = [0, -1];
const UP: Point2 = [0, 1];

/** The two circles where a part meets a neighbour, inside and outside. */
function junctionLandmarks(
  side: 'lower' | 'upper',
  z: number,
  insideDiameter: number,
  outsideDiameter: number,
  role: string
): Landmark[] {
  return [
    { key: `${side}-inside`, z, diameter: insideDiameter, role: `${role} (inside)`, junction: side },
    { key: `${side}-outside`, z, diameter: outsideDiameter, role: `${role} (outside)`, junction: side },
  ];
}

/** A cavity: the volume the part encloses, from `-margin` up to its inside surface. */
function cavityProfile(insideRadius: number, margin: number, steps: ProfileStep[]): Profile {
  return {
    start: [0, -margin],
    steps: [line(insideRadius, -margin), line(insideRadius, 0), ...steps],
  };
}

/** A profile step raised by `dz`: a head drawn above its straight flange. */
function lift(step: ProfileStep, dz: number): ProfileStep {
  if (dz === 0) return step;
  const up = (p: Point2): Point2 => [p[0], p[1] + dz];
  switch (step.kind) {
    case 'line':
      return { kind: 'line', to: up(step.to) };
    case 'arc':
      return { kind: 'arc', to: up(step.to), through: up(step.through) };
    case 'ellipse':
      return { ...step, to: up(step.to) };
    case 'bezier':
      return { kind: 'bezier', to: up(step.to), controls: step.controls.map(up) };
  }
}

/** Points of a circular arc in the meridian half-plane, for a mid-surface meridian. */
function arcPoints(centre: Point2, radius: number, from: number, to: number, count = 32): Point2[] {
  return Array.from({ length: count + 1 }, (_, i): Point2 => {
    const angle = from + ((to - from) * i) / count;
    return [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)];
  });
}

/** The shape of a formed head with no straight flange, tangent line at z = 0, crown up. */
interface HeadShape {
  /** From the outside of the tangent line, `[a + t, 0]`, up to the axis. */
  readonly outside: readonly ProfileStep[];
  /** The inside surface's height on the axis. */
  readonly insideTop: number;
  /** From the inside on the axis down to the inside of the tangent line, `[a, 0]`. */
  readonly inside: readonly ProfileStep[];
  /** The same inside surface the other way round, from `[a, 0]` up to the axis: the cavity. */
  readonly insideUp: readonly ProfileStep[];
  readonly zInside: (rho: number) => number;
  readonly zOutside: (rho: number) => number;
  readonly surfaceAt: (rho: number) => WallSurface;
  /** The mid-surface at the tangent line, where the head meets its shell when it has no flange. */
  readonly tangentSurface: WallSurface;
  /** The mid-surface meridian from the tangent line to the pole. */
  readonly meridian: readonly Point2[];
  readonly height: number;
  readonly landmarks: readonly Landmark[];
  readonly notes: readonly Note[];
}

/**
 * A formed head on its straight flange: the cylinder of length `SF` between the head-to-shell
 * weld and the tangent line, which moves that weld off the discontinuity. Zero is an answer — a
 * head welded straight on — and absence is the question unasked, refused under analysis.
 */
function formedHead(component: ComponentDefinition, context: RunContext, a: number, t: number, shape: HeadShape) {
  const flange = signedDimension(component, Sym.STRAIGHT_FLANGE_LENGTH);
  if (flange !== undefined && flange < 0) {
    throw new BuildError(
      component,
      `has a straight flange of ${mm(flange)}`,
      scope('out_of_scope', Sym.STRAIGHT_FLANGE_LENGTH, '≥ 0', mm(flange))
    );
  }
  const sf = flange ?? 0;
  const notes: Note[] = [...shape.notes];
  if (flange === undefined) {
    notes.push(
      analysisNote(
        'Straight flange length not stated — drawn without one, so the head-to-shell weld sits on the tangent line',
        Sym.STRAIGHT_FLANGE_LENGTH,
        scope('assumed', Sym.STRAIGHT_FLANGE_LENGTH, 'stated', 'not stated — drawn 0 mm, the weld on the tangent line')
      )
    );
  }

  const diameter = 2 * a;
  const tangent: Landmark[] =
    sf > 0
      ? [
          { key: 'tangent-inside', z: sf, diameter, role: 'Tangent line (inside)' },
          { key: 'tangent-outside', z: sf, diameter: diameter + 2 * t, role: 'Tangent line (outside)' },
        ]
      : [];

  return {
    solid: context.kernel.revolve({
      start: [a, 0],
      steps: [
        line(a + t, 0),
        ...(sf > 0 ? [line(a + t, sf)] : []),
        ...shape.outside.map((s) => lift(s, sf)),
        line(0, shape.insideTop + sf),
        ...shape.inside.map((s) => lift(s, sf)),
      ],
    }),
    height: shape.height + sf,
    lower: {
      insideDiameter: diameter,
      outsideDiameter: diameter + 2 * t,
      wall: { surface: sf > 0 ? cylinderSurface(a + t / 2) : shape.tangentSurface, thickness: t, meridian: DOWN },
    },
    upper: null,
    landmarks: [
      ...junctionLandmarks('lower', 0, diameter, diameter + 2 * t, sf > 0 ? 'Straight flange end' : 'Tangent line'),
      ...tangent,
      ...shape.landmarks.map((l) => ({ ...l, z: l.z + sf })),
    ],
    host: headCrownHost(
      context,
      a,
      t,
      (rho) => shape.zInside(rho) + sf,
      (rho) => shape.zOutside(rho) + sf,
      () => cavityProfile(a, a / 4, [...(sf > 0 ? [line(a, sf)] : []), ...shape.insideUp.map((s) => lift(s, sf))]),
      shape.surfaceAt
    ),
    meridian: [[a + t / 2, 0] as Point2, ...shape.meridian.map((p): Point2 => [p[0], p[1] + sf])].filter(
      (p, i, all) => i === 0 || Math.hypot(p[0] - all[i - 1][0], p[1] - all[i - 1][1]) > 1e-9
    ),
    tangentLine: sf,
    notes,
  };
}

function headCrownHost(
  context: RunContext,
  insideRadius: number,
  thickness: number,
  zInside: (rho: number) => number,
  zOutside: (rho: number) => number,
  cavity: () => Profile,
  surfaceAt: (rho: number) => WallSurface
): HostSurface {
  let cached: ReturnType<RunContext['kernel']['revolve']> | undefined;
  const middle = (rho: number) => (zInside(rho) + zOutside(rho)) / 2;
  return {
    anchor: 'head_crown',
    offsetRange: [0, insideRadius],
    defaultOffset: 0,
    frameAt(rho: number, azimuth: number): HostFrame {
      const phi = azimuth * DEG;
      const outside = zOutside(rho);
      return {
        origin: [rho * Math.cos(phi), rho * Math.sin(phi), outside],
        axis: [0, 0, 1],
        wall: outside - zInside(rho),
      };
    },
    cavity() {
      cached ??= context.kernel.revolve(cavity());
      return cached;
    },
    sideOf(point) {
      const rho = Math.hypot(point[0], point[1]);
      return Math.abs(point[2] - zOutside(rho)) < Math.abs(point[2] - zInside(rho)) ? 'outside' : 'inside';
    },
    normalFrameAt(rho: number, azimuth: number) {
      // The inside surface's slope at rho, by a central difference kept on the head. Every head is
      // drawn as a true offset of its inside, so the normal there runs t to the outside surface
      // and the wall crossed is exactly t.
      const h = Math.max(1e-6, 1e-5 * insideRadius);
      const low = Math.max(0, rho - h);
      const high = Math.min(insideRadius, rho + h);
      const slope = high > low ? (zInside(high) - zInside(low)) / (high - low) : 0;
      const length = Math.hypot(1, slope);
      // Outward and up: (−slope, 1) normalised. On the knuckle near its tangent line the slope is
      // large and negative, and the normal turns towards horizontal.
      const [nr, nz] = Number.isFinite(slope) ? [-slope / length, 1 / length] : [1, 0];
      const inside: Point2 = [rho, zInside(rho)];
      const out: Point2 = [rho + thickness * nr, inside[1] + thickness * nz];
      const phi = azimuth * DEG;
      return {
        frame: {
          origin: [out[0] * Math.cos(phi), out[0] * Math.sin(phi), out[1]] as Vec3,
          axis: [nr * Math.cos(phi), nr * Math.sin(phi), nz] as Vec3,
          wall: thickness,
        },
        inside,
        tangent: [nz, -nr] as Point2,
      };
    },
    wallAt(rho: number): WallAt {
      // The slope of the mid-surface, by a central difference kept inside the crown. Every head
      // is drawn as a true offset of its inside, so the wall is t thick normal to it everywhere.
      const h = Math.max(1e-6, 1e-4 * insideRadius);
      const low = Math.max(0, rho - h);
      const high = Math.min(insideRadius, rho + h);
      const slope = high > low ? (middle(high) - middle(low)) / (high - low) : 0;
      const length = Math.hypot(1, slope);
      return { surface: surfaceAt(rho), thickness, meridian: [1 / length, slope / length] };
    },
  };
}

/** The side of a course a point lies on: the nearer of its two radii at that height. */
function courseSide(course: CourseShape) {
  return (point: readonly [number, number, number]): 'inside' | 'outside' => {
    const rho = Math.hypot(point[0], point[1]);
    return Math.abs(rho - course.outsideRadiusAt(point[2])) < Math.abs(rho - course.insideRadiusAt(point[2]))
      ? 'outside'
      : 'inside';
  };
}

export const cylindricalShell: RunBuilder = (component, context) => {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const notes: Note[] = [];

  let length = optionalDimension(component, Sym.COURSE_LENGTH);
  if (length === undefined) {
    length = diameter;
    notes.push(assumedNote(`Course length not stated — drawn ${mm(length)} long`, Sym.COURSE_LENGTH, mm(length)));
  }

  const a = diameter / 2;
  const outside = a + thickness;
  const surface = cylinderSurface(a + thickness / 2);
  let cavity: ReturnType<RunContext['kernel']['revolve']> | undefined;
  const course: CourseShape = {
    halfApexAngle: 0,
    thickness,
    insideRadiusAt: () => a,
    outsideRadiusAt: () => outside,
  };
  // §4.12 Type 12: a circular course divided into two chambers by a stay plate.
  const { plates, note: plateNote } = dividingPlates(component, context.kernel, a, length);
  if (plateNote) notes.push(plateNote);

  return {
    solid: context.kernel.revolve({
      start: [a, 0],
      steps: [line(outside, 0), line(outside, length), line(a, length)],
    }),
    extraSolids: plates,
    height: length,
    lower: { insideDiameter: diameter, outsideDiameter: 2 * outside, wall: { surface, thickness, meridian: DOWN } },
    upper: { insideDiameter: diameter, outsideDiameter: 2 * outside, wall: { surface, thickness, meridian: UP } },
    landmarks: [
      ...junctionLandmarks('lower', 0, diameter, 2 * outside, 'Course end'),
      ...junctionLandmarks('upper', length, diameter, 2 * outside, 'Course end'),
    ],
    host: {
      anchor: 'shell_side',
      offsetRange: [0, length],
      defaultOffset: length / 2,
      outsideRadius: outside,
      course,
      sideOf: courseSide(course),
      frameAt(offset: number, azimuth: number): HostFrame {
        const phi = azimuth * DEG;
        return {
          origin: [outside * Math.cos(phi), outside * Math.sin(phi), offset],
          axis: [Math.cos(phi), Math.sin(phi), 0],
          wall: thickness,
        };
      },
      cavity() {
        cavity ??= context.kernel.revolve({
          start: [0, -a],
          steps: [line(a, -a), line(a, length + a), line(0, length + a)],
        });
        return cavity;
      },
      wallAt: () => ({ surface, thickness, meridian: UP }),
    },
    meridian: [
      [a + thickness / 2, 0],
      [a + thickness / 2, length],
    ],
    notes,
  };
};

/**
 * A cone, large end down. `D` and α are required; the length comes from `Lc`, or failing that
 * from the small end diameter `D_S`.
 */
export const conicalShell: RunBuilder = (component, context) => {
  // CODAP C2.3.8: offset axes make it a lofted body. With no small end the offset cannot be
  // resolved, and the rules engine keeps the symmetric cone too.
  if (optionalDimension(component, Sym.CONE_AXIS_OFFSET) !== undefined && optionalDimension(component, Sym.SMALL_END_DIAMETER) !== undefined) {
    return offsetConicalShell(component, context);
  }
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const alpha = requireDimension(component, Sym.HALF_APEX_ANGLE);
  if (alpha >= 90) {
    throw new BuildError(
      component,
      `has a half-apex angle of ${alpha}°, a cone needs less than 90°`,
      scope('out_of_scope', Sym.HALF_APEX_ANGLE, '< 90°', `${alpha}°`)
    );
  }
  const tan = Math.tan(alpha * DEG);
  const notes: Note[] = [];

  const statedLength = optionalDimension(component, Sym.COURSE_LENGTH);
  const statedSmallEnd = optionalDimension(component, Sym.SMALL_END_DIAMETER);
  let length: number;
  if (statedLength !== undefined) {
    length = statedLength;
    const derived = diameter - 2 * length * tan;
    if (statedSmallEnd !== undefined && Math.abs(derived - statedSmallEnd) > 0.5) {
      notes.push(
        note(
          `Small end stated as ${mm(statedSmallEnd)} but D, α and Lc give ${mm(derived)} — drawn from Lc`,
          Sym.SMALL_END_DIAMETER,
          scope('mismatch', Sym.SMALL_END_DIAMETER, `${mm(derived)}, from D, α and Lc within 0.5 mm`, `stated ${mm(statedSmallEnd)}`)
        )
      );
    }
  } else if (statedSmallEnd !== undefined && tan > 0) {
    length = (diameter - statedSmallEnd) / (2 * tan);
  } else {
    length = diameter / 2;
    notes.push(
      assumedNote(`Neither course length nor small end diameter stated — drawn ${mm(length)} long`, Sym.COURSE_LENGTH, mm(length))
    );
  }

  const smallEnd = diameter - 2 * length * tan;
  if (smallEnd <= 0) {
    throw new BuildError(
      component,
      `closes to a point before its ${mm(length)} length`,
      scope('out_of_scope', Sym.COURSE_LENGTH, `< ${mm(diameter / (2 * tan))}, where it closes`, mm(length))
    );
  }
  const a0 = diameter / 2;
  const a1 = smallEnd / 2;
  const cosA = Math.cos(alpha * DEG);
  const sinA = Math.sin(alpha * DEG);
  // Thickness is normal to the wall; across a horizontal section it reads t / cos α.
  const across = thickness / cosA;

  // §4.3.12: a knuckle at the large end and a flare at the small end, each tangent to the cone
  // and to the cylinder it meets, so that end of the part is a cylinder of D or D_S. Both are
  // inside radii: the knuckle's centre lies inside the vessel, the flare's outside it. Unstated,
  // the end is §4.3.11's sharp corner, at the cone's own section.
  const knuckle = optionalDimension(component, Sym.KNUCKLE_RADIUS);
  const flare = optionalDimension(component, Sym.FLARE_RADIUS);
  // §4.3.12's t_k and t_f: formed from their own plate, on the cone's bore. Unstated, the cone's wall.
  const tk = knuckle !== undefined ? (optionalDimension(component, Sym.KNUCKLE_THICKNESS) ?? thickness) : thickness;
  const tf = flare !== undefined ? (optionalDimension(component, Sym.FLARE_THICKNESS) ?? thickness) : thickness;
  const flareWall = Math.max(thickness, tf);
  const halfTurn = Math.tan((alpha * DEG) / 2);
  const slant = length / cosA;
  for (const [symbol, radius, limit, what] of [
    [Sym.KNUCKLE_RADIUS, knuckle, a0, `${mm(a0)}, the large end's inside radius`],
    [Sym.FLARE_RADIUS, flare, flareWall, `> ${mm(flareWall)}, the wall, so the flare's outside has a radius`],
  ] as const) {
    if (radius === undefined) continue;
    if (symbol === Sym.KNUCKLE_RADIUS ? !(radius > 0 && radius < limit) : !(radius > limit)) {
      throw new BuildError(component, `cannot have a ${symbol.replace(/_/g, ' ')} of ${mm(radius)}`, scope('out_of_scope', symbol, symbol === Sym.KNUCKLE_RADIUS ? `> 0 and < ${what}` : what, mm(radius)));
    }
  }
  if (((knuckle ?? 0) + (flare ?? 0)) * halfTurn > slant) {
    throw new BuildError(
      component,
      `has a knuckle and a flare that meet before the cone does: ${mm(((knuckle ?? 0) + (flare ?? 0)) * halfTurn)} of its ${mm(slant)} slant`,
      scope('out_of_scope', 'knuckle and flare along the cone', `≤ ${mm(slant)}, the cone's slant length`, mm(((knuckle ?? 0) + (flare ?? 0)) * halfTurn))
    );
  }

  // In the part's frame z = 0 is its lower end. The cone's inside line runs between its two
  // virtual corners, where it would meet the cylinders were the ends sharp.
  const below = knuckle !== undefined ? knuckle * halfTurn : 0;
  const above = flare !== undefined ? flare * halfTurn : 0;
  const z0 = below;
  const z1 = below + length;
  const height = z1 + above;
  const insideAt = (z: number) => a0 - (z - z0) * tan;
  // The knuckle about (a0 − r_k, 0), the flare about (a1 + r_f, height); both turn through α.
  const kc: Point2 = [a0 - (knuckle ?? 0), 0];
  const fc: Point2 = [a1 + (flare ?? 0), height];
  const onKnuckle = (radius: number, angle: number): Point2 => [kc[0] + radius * Math.cos(angle), radius * Math.sin(angle)];
  const onFlare = (radius: number, angle: number): Point2 => [fc[0] - radius * Math.cos(angle), height - radius * Math.sin(angle)];
  const a = alpha * DEG;
  // Where the straight cone begins and ends, inside and outside.
  const coneLow = knuckle !== undefined ? onKnuckle(knuckle, a)[1] : 0;
  const coneHigh = flare !== undefined ? onFlare(flare, a)[1] : height;

  // A knuckle or flare thicker or thinner than the cone meets it at its tangent line in a step,
  // faired 3:1 by weld metal on whichever is thinner (§4.2.5.2.c.4; user decision 2026-11-20:
  // a torus or a cone is never cut thinner). On the cone the build-up runs along its meridian; on
  // the arc, round it.
  const TAPER = 3;
  const alongCone = (p: Point2, d: number): Point2 => [p[0] - d * sinA, p[1] + d * cosA];
  const dk = tk - thickness;
  const df = tf - thickness;
  const fair = 1e-9;
  const buildUp: { key: string; at: Point2; role: string }[] = [];
  const onCone = (dk > fair ? TAPER * dk : 0) + (df > fair ? TAPER * df : 0);
  const straight = slant - ((knuckle ?? 0) + (flare ?? 0)) * halfTurn;
  if (onCone > straight + fair) {
    throw new BuildError(
      component,
      `has no room on its straight length to fair its knuckle or flare into the cone: ${mm(onCone)} of ${mm(straight)}`,
      scope('out_of_scope', 'build-up along the cone', `≤ ${mm(straight)}, the straight cone between knuckle and flare`, mm(onCone))
    );
  }
  const knuckleSteps = (): ProfileStep[] => {
    const outer = knuckle! + tk;
    if (dk > fair) {
      const toe = alongCone(onKnuckle(knuckle! + thickness, a), TAPER * dk);
      buildUp.push({ key: 'knuckle-cone-buildup', at: toe, role: `${TAPER}:1 weld metal build-up on the cone to the ${mm(tk)} knuckle, §4.2.5.2.c.4` });
      return [line(a0 + tk, 0), arc(onKnuckle(outer, a), onKnuckle(outer, a / 2)), line(...toe)];
    }
    if (dk < -fair) {
      const end = a - (TAPER * -dk) / outer;
      if (!(end > 0)) {
        throw new BuildError(component, `has a knuckle too short to take its build-up to the cone's wall`, scope('out_of_scope', Sym.KNUCKLE_THICKNESS, `≥ ${mm(thickness - (a * outer) / TAPER)}`, mm(tk)));
      }
      buildUp.push({ key: 'knuckle-cone-buildup', at: onKnuckle(outer, end), role: `${TAPER}:1 weld metal build-up on the knuckle to the ${mm(thickness)} cone, §4.2.5.2.c.4` });
      return [line(a0 + tk, 0), arc(onKnuckle(outer, end), onKnuckle(outer, end / 2)), line(...onKnuckle(knuckle! + thickness, a))];
    }
    return [line(a0 + tk, 0), arc(onKnuckle(outer, a), onKnuckle(outer, a / 2))];
  };
  const flareSteps = (): ProfileStep[] => {
    const outer = flare! - tf;
    if (df > fair) {
      const toe = alongCone(onFlare(flare! - thickness, a), -TAPER * df);
      buildUp.push({ key: 'flare-cone-buildup', at: toe, role: `${TAPER}:1 weld metal build-up on the cone to the ${mm(tf)} flare, §4.2.5.2.c.4` });
      return [line(...toe), line(...onFlare(outer, a)), arc([a1 + tf, height], onFlare(outer, a / 2))];
    }
    if (df < -fair) {
      const end = a - (TAPER * -df) / outer;
      if (!(end > 0)) {
        throw new BuildError(component, `has a flare too short to take its build-up to the cone's wall`, scope('out_of_scope', Sym.FLARE_THICKNESS, `≥ ${mm(thickness - (a * outer) / TAPER)}`, mm(tf)));
      }
      buildUp.push({ key: 'flare-cone-buildup', at: onFlare(outer, end), role: `${TAPER}:1 weld metal build-up on the flare to the ${mm(thickness)} cone, §4.2.5.2.c.4` });
      return [line(...onFlare(flare! - thickness, a)), line(...onFlare(outer, end)), arc([a1 + tf, height], onFlare(outer, end / 2))];
    }
    return [line(...onFlare(outer, a)), arc([a1 + tf, height], onFlare(outer, a / 2))];
  };

  const outsideSteps: ProfileStep[] = [
    ...(knuckle !== undefined ? knuckleSteps() : [line(a0 + across, 0)]),
    ...(flare !== undefined ? flareSteps() : [line(a1 + across, height)]),
  ];
  const insideDown: ProfileStep[] = [
    ...(flare !== undefined
      ? [line(a1, height), arc(onFlare(flare, a), onFlare(flare, a / 2))]
      : [line(a1, height)]),
    ...(knuckle !== undefined ? [line(...onKnuckle(knuckle, a)), arc([a0, 0], onKnuckle(knuckle, a / 2))] : []),
  ];
  const insideUp: ProfileStep[] = [
    ...(knuckle !== undefined ? [arc(onKnuckle(knuckle, a), onKnuckle(knuckle, a / 2))] : []),
    ...(flare !== undefined
      ? [line(...onFlare(flare, a)), arc([a1, height], onFlare(flare, a / 2))]
      : [line(a1, height)]),
  ];

  const margin = Math.min(height, a1) / 4;
  let cavity: ReturnType<RunContext['kernel']['revolve']> | undefined;
  const course: CourseShape = {
    halfApexAngle: alpha,
    thickness,
    insideRadiusAt: insideAt,
    outsideRadiusAt: (offset: number) => insideAt(offset) + across,
  };
  // The mid-surface's circumferential radius of curvature is its distance to the axis along
  // the normal: r / cos α.
  const surfaceAt = (offset: number): WallSurface => ({
    kind: 'cone',
    principalRadii: [null, (insideAt(offset) + across / 2) / cosA],
  });
  const upward: Point2 = [-sinA, cosA];

  // A knuckled or flared end is a cylinder's end: it meets its neighbour square, on D or D_S.
  const end = (side: 'lower' | 'upper'): Junction => {
    const curved = side === 'lower' ? knuckle !== undefined : flare !== undefined;
    const inside = side === 'lower' ? a0 : a1;
    const z = side === 'lower' ? 0 : height;
    if (curved) {
      const wall = side === 'lower' ? tk : tf;
      return {
        insideDiameter: 2 * inside,
        outsideDiameter: 2 * (inside + wall),
        wall: { surface: cylinderSurface(inside + wall / 2), thickness: wall, meridian: side === 'lower' ? DOWN : UP },
        straightLength: 0,
      };
    }
    return {
      insideDiameter: 2 * inside,
      outsideDiameter: 2 * (inside + across),
      wall: { surface: surfaceAt(z), thickness, meridian: side === 'lower' ? [sinA, -cosA] : upward },
    };
  };
  const lower = end('lower');
  const upper = end('upper');
  const tangent = (key: string, centreSide: 'knuckle' | 'flare', role: string): Landmark[] => {
    const at = (radius: number) => (centreSide === 'knuckle' ? onKnuckle(radius, a) : onFlare(radius, a));
    const inner = at(centreSide === 'knuckle' ? knuckle! : flare!);
    const outer = at(centreSide === 'knuckle' ? knuckle! + tk : flare! - tf);
    return [
      { key: `${key}-inside`, z: inner[1], diameter: 2 * inner[0], role: `${role} (inside)` },
      { key: `${key}-outside`, z: outer[1], diameter: 2 * outer[0], role: `${role} (outside)` },
    ];
  };

  return {
    solid: context.kernel.revolve({ start: [a0, 0], steps: [...outsideSteps, ...insideDown] }),
    height,
    lower,
    upper,
    landmarks: [
      ...junctionLandmarks('lower', 0, lower.insideDiameter, lower.outsideDiameter, knuckle !== undefined ? 'Large end, knuckle to cylinder' : 'Large end'),
      ...junctionLandmarks('upper', height, upper.insideDiameter, upper.outsideDiameter, flare !== undefined ? 'Small end, flare to cylinder' : 'Small end'),
      ...(knuckle !== undefined ? tangent('knuckle-cone', 'knuckle', 'Knuckle-to-cone tangent line') : []),
      ...(flare !== undefined ? tangent('flare-cone', 'flare', 'Flare-to-cone tangent line') : []),
      ...buildUp.map((b) => ({ key: b.key, z: b.at[1], diameter: 2 * b.at[0], role: b.role })),
    ],
    host: {
      anchor: 'shell_side',
      // A nozzle or a ring sits on the straight cone, never on the knuckle or the flare.
      offsetRange: [coneLow, coneHigh],
      defaultOffset: (coneLow + coneHigh) / 2,
      course,
      sideOf: courseSide(course),
      frameAt(offset: number, azimuth: number): HostFrame {
        const phi = azimuth * DEG;
        const r = insideAt(offset) + across;
        return {
          origin: [r * Math.cos(phi), r * Math.sin(phi), offset],
          axis: [cosA * Math.cos(phi), cosA * Math.sin(phi), sinA],
          wall: thickness,
        };
      },
      cavity() {
        cavity ??= context.kernel.revolve({
          start: [0, -margin],
          steps: [line(a0, -margin), line(a0, 0), ...insideUp, line(a1, height + margin), line(0, height + margin)],
        });
        return cavity;
      },
      wallAt: (offset) => ({ surface: surfaceAt(offset), thickness, meridian: upward }),
    },
    meridian: [
      // On each arc, its own mid-surface: a knuckle thicker than the cone steps out by half the difference.
      ...(knuckle !== undefined ? arcPoints(kc, knuckle + tk / 2, 0, a, 16) : [[a0 + across / 2, 0] as Point2]),
      ...(flare !== undefined
        ? arcPoints(fc, flare - tf / 2, Math.PI + a, Math.PI, 16)
        : [[a1 + across / 2, height] as Point2]),
    ],
    notes,
  };
};

/**
 * A spherical course: a whole sphere on its own, and cut to meet its neighbours where it has
 * them — at the plane where its inside surface reaches the neighbour's opening, so the metal is
 * what is built and nothing more. The two walls then meet at an angle: a real discontinuity, not
 * a tangent one, which the ports report.
 */
export const sphericalShell: RunBuilder = (component, context) => {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const a = diameter / 2;
  const outside = a + thickness;
  const mean = a + thickness / 2;

  const opening = (stated: number | undefined, where: string): number | undefined => {
    if (stated === undefined) return undefined;
    if (stated / 2 >= a) {
      throw new BuildError(
        component,
        `cannot meet the ${mm(stated)} opening ${where} it: a sphere of ${mm(diameter)} inside is no wider`,
        scope('out_of_scope', `inside diameter of the part ${where}`, `< ${mm(diameter)}, the sphere's`, mm(stated))
      );
    }
    return stated / 2;
  };
  const rb = opening(context.belowInsideDiameter, 'below');
  const ru = opening(context.aboveInsideDiameter, 'above');

  // The centre sits so that the lower cut — or the lower pole — is at z = 0.
  const c = rb !== undefined ? Math.sqrt(a * a - rb * rb) : outside;
  const zu = ru !== undefined ? c + Math.sqrt(a * a - ru * ru) : c + outside;
  const outsideAt = (z: number) => Math.sqrt(Math.max(0, outside * outside - (z - c) ** 2));
  const meanAt = (z: number) => Math.sqrt(Math.max(0, mean * mean - (z - c) ** 2));

  const bottomOutside: Point2 = rb !== undefined ? [outsideAt(0), 0] : [0, 0];
  const topOutside: Point2 = ru !== undefined ? [outsideAt(zu), zu] : [0, c + outside];
  const bottomInside: Point2 = rb !== undefined ? [rb, 0] : [0, c - a];
  const steps: ProfileStep[] = [
    ...(rb !== undefined ? [line(bottomOutside[0], 0)] : []),
    arc(topOutside, [outside, c]),
    ru !== undefined ? line(ru, zu) : line(0, c + a),
    arc(bottomInside, [a, c]),
  ];

  const surface = sphereSurface(mean);
  const end = (z: number, r: number, side: 'lower' | 'upper') => {
    const rel = z - c;
    const away: Point2 = side === 'lower' ? [rel / mean, -meanAt(z) / mean] : [-rel / mean, meanAt(z) / mean];
    return {
      insideDiameter: 2 * r,
      outsideDiameter: 2 * outsideAt(z),
      wall: { surface, thickness, meridian: away },
    };
  };
  const lower = rb !== undefined ? end(0, rb, 'lower') : null;
  const upper = ru !== undefined ? end(zu, ru, 'upper') : null;

  // The mid-surface meridian, from the lower cut or pole to the upper one.
  const angleOf = (z: number) => Math.asin(Math.max(-1, Math.min(1, (z - c) / mean)));
  const from = rb !== undefined ? angleOf(0) : -Math.PI / 2;
  const to = ru !== undefined ? angleOf(zu) : Math.PI / 2;

  return {
    solid: context.kernel.revolve({ start: rb !== undefined ? [rb, 0] : [0, 0], steps }),
    height: ru !== undefined ? zu : c + outside,
    lower,
    upper,
    landmarks: [
      { key: 'equator-inside', z: c, diameter, role: 'Equator (inside)' },
      { key: 'equator-outside', z: c, diameter: 2 * outside, role: 'Equator (outside)' },
      ...(lower ? junctionLandmarks('lower', 0, lower.insideDiameter, lower.outsideDiameter, 'Sphere opening') : []),
      ...(upper ? junctionLandmarks('upper', zu, upper.insideDiameter, upper.outsideDiameter, 'Sphere opening') : []),
    ],
    host: sphereHost(context, a, outside, c, ru ?? 0),
    meridian: arcPoints([0, c], mean, from, to, 48),
    notes: [],
  };
};

/**
 * The upper half of a sphere, as a host. Like a head's crown, the offset is the distance from
 * the vessel axis; unlike it, what stands there is normal to the surface — §4.5.10's radial
 * nozzle in a sphere.
 */
function sphereHost(
  context: RunContext,
  inside: number,
  outside: number,
  centre: number,
  topOpening: number
): HostSurface {
  let cavity: ReturnType<RunContext['kernel']['revolve']> | undefined;
  const mean = (inside + outside) / 2;
  return {
    anchor: 'head_crown',
    // Cut to meet a neighbour above, its upper half keeps only the ring outside that opening.
    offsetRange: [topOpening, inside],
    defaultOffset: topOpening > 0 ? (topOpening + inside) / 2 : 0,
    frameAt(rho: number, azimuth: number): HostFrame {
      const phi = azimuth * DEG;
      const up = Math.sqrt(Math.max(0, outside * outside - rho * rho));
      return {
        origin: [rho * Math.cos(phi), rho * Math.sin(phi), centre + up],
        axis: [(rho / outside) * Math.cos(phi), (rho / outside) * Math.sin(phi), up / outside],
        wall: outside - inside,
      };
    },
    cavity() {
      cavity ??= context.kernel.revolve({
        start: [0, centre - inside],
        steps: [arc([0, centre + inside], [inside, centre])],
      });
      return cavity;
    },
    sideOf(point) {
      const distance = Math.hypot(point[0], point[1], point[2] - centre);
      return Math.abs(distance - outside) < Math.abs(distance - inside) ? 'outside' : 'inside';
    },
    wallAt(rho: number): WallAt {
      const up = Math.sqrt(Math.max(0, outside * outside - rho * rho));
      return { surface: sphereSurface(mean), thickness: outside - inside, meridian: [up / outside, -rho / outside] };
    },
    normalFrameAt(rho: number, azimuth: number) {
      // On a sphere every normal is a radius: through the inside surface at rho, out to the outside.
      const up = Math.sqrt(Math.max(0, inside * inside - rho * rho));
      const [nr, nz] = [rho / inside, up / inside];
      const phi = azimuth * DEG;
      return {
        frame: {
          origin: [outside * nr * Math.cos(phi), outside * nr * Math.sin(phi), centre + outside * nz] as Vec3,
          axis: [nr * Math.cos(phi), nr * Math.sin(phi), nz] as Vec3,
          wall: outside - inside,
        },
        inside: [rho, centre + up] as Point2,
        tangent: [nz, -nr] as Point2,
      };
    },
  };
}

export const hemisphericalHead: RunBuilder = (component, context) => {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const a = diameter / 2;
  const outside = a + thickness;
  const s = Math.SQRT1_2;
  const surface = sphereSurface(a + thickness / 2);

  return formedHead(component, context, a, thickness, {
    outside: [arc([0, outside], [outside * s, outside * s])],
    insideTop: a,
    inside: [arc([a, 0], [a * s, a * s])],
    insideUp: [arc([0, a], [a * s, a * s])],
    zInside: (rho) => (rho < a ? Math.sqrt(a * a - rho * rho) : 0),
    zOutside: (rho) => Math.sqrt(Math.max(0, outside * outside - rho * rho)),
    surfaceAt: () => surface,
    tangentSurface: surface,
    meridian: arcPoints([0, 0], a + thickness / 2, 0, Math.PI / 2),
    height: outside,
    landmarks: [],
    notes: [],
  });
};

/**
 * A torispherical head: a crown of radius `L` joined to the tangent line by a knuckle of
 * radius `r`, both measured inside. The outside surface is their offset by `t`.
 */
export const torisphericalHead: RunBuilder = (component, context) => {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const crown = requireDimension(component, Sym.CROWN_RADIUS);
  const knuckle = requireDimension(component, Sym.KNUCKLE_RADIUS);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const a = diameter / 2;

  if (knuckle >= a) {
    throw new BuildError(
      component,
      `has a knuckle radius (${mm(knuckle)}) as large as its radius`,
      scope('out_of_scope', Sym.KNUCKLE_RADIUS, `< ${mm(a)}, the inside radius`, mm(knuckle))
    );
  }
  if (crown <= a) {
    throw new BuildError(
      component,
      `has a crown radius (${mm(crown)}) no larger than its radius (${mm(a)}) — no crown meets the knuckle`,
      scope('out_of_scope', Sym.CROWN_RADIUS, `> ${mm(a)}, the inside radius`, mm(crown))
    );
  }

  // Knuckle centre on the tangent line, crown centre on the axis below it.
  const xc = a - knuckle;
  const zc = -Math.sqrt((crown - knuckle) ** 2 - xc ** 2);
  const beta = Math.atan2(-zc, xc);

  const onKnuckle = (radius: number, angle: number): Point2 => [
    xc + radius * Math.cos(angle),
    radius * Math.sin(angle),
  ];
  const onCrown = (radius: number, angle: number): Point2 => [
    radius * Math.cos(angle),
    zc + radius * Math.sin(angle),
  ];
  const crownMiddle = (beta + Math.PI / 2) / 2;
  const outsideKnuckle = knuckle + thickness;
  const outsideCrown = crown + thickness;

  const insideTangent = onKnuckle(knuckle, beta);
  const outsideTangent = onKnuckle(outsideKnuckle, beta);

  const zOf = (rho: number, crownRadius: number, knuckleRadius: number): number =>
    rho <= xc + knuckleRadius * Math.cos(beta)
      ? zc + Math.sqrt(crownRadius ** 2 - rho ** 2)
      : Math.sqrt(Math.max(0, knuckleRadius ** 2 - (rho - xc) ** 2));

  // The mid-surface: a sphere over the crown, a torus over the knuckle, whose circumferential
  // radius is the distance to the axis along the normal.
  const meanKnuckle = knuckle + thickness / 2;
  const meanCrown = crown + thickness / 2;
  const surfaceAt = (rho: number): WallSurface => {
    if (rho <= xc + meanKnuckle * Math.cos(beta)) return sphereSurface(meanCrown);
    const cos = Math.min(1, Math.max(1e-9, (rho - xc) / meanKnuckle));
    return { kind: 'torus', principalRadii: [meanKnuckle, rho / cos] };
  };

  const crownKnuckle: Landmark[] = [
    {
      key: 'crown-knuckle-inside',
      z: insideTangent[1],
      diameter: 2 * insideTangent[0],
      role: 'Crown-to-knuckle tangent line (inside)',
    },
    {
      key: 'crown-knuckle-outside',
      z: outsideTangent[1],
      diameter: 2 * outsideTangent[0],
      role: 'Crown-to-knuckle tangent line (outside)',
    },
  ];

  // Under a transition ring that carries its flange and the first part of its knuckle, the head
  // is drawn from the seam on: a cut normal to the wall at `s` along the mid-surface.
  if (context.seamDistance !== undefined) {
    const s = context.seamDistance;
    const phiS = s / meanKnuckle;
    if (!(s > 0) || !(phiS < beta)) {
      throw new BuildError(
        component,
        `is cut by its transition ring ${mm(s)} along its knuckle, which is ${mm(meanKnuckle * beta)} long at mid-wall`,
        scope('out_of_scope', 'head_seam_distance', `> 0 and < ${mm(meanKnuckle * beta)}, on the knuckle`, mm(s))
      );
    }
    const seamInside = onKnuckle(knuckle, phiS);
    const seamOutside = onKnuckle(outsideKnuckle, phiS);
    const rest = (phiS + beta) / 2;
    const meanSeam = xc + meanKnuckle * Math.cos(phiS);
    const cavity = () => cavityProfile(a, a / 4, [arc(insideTangent, onKnuckle(knuckle, beta / 2)), arc([0, zc + crown], onCrown(crown, crownMiddle))]);
    return {
      solid: context.kernel.revolve({
        start: seamInside,
        steps: [
          line(seamOutside[0], seamOutside[1]),
          arc(outsideTangent, onKnuckle(outsideKnuckle, rest)),
          arc([0, zc + outsideCrown], onCrown(outsideCrown, crownMiddle)),
          line(0, zc + crown),
          arc(insideTangent, onCrown(crown, crownMiddle)),
          arc(seamInside, onKnuckle(knuckle, rest)),
        ],
      }),
      // In the head's own frame the tangent line stays at z = 0, inside the ring above it.
      height: zc + outsideCrown,
      lower: {
        insideDiameter: 2 * seamInside[0],
        outsideDiameter: 2 * seamOutside[0],
        straightLength: 0,
        wall: {
          surface: { kind: 'torus', principalRadii: [meanKnuckle, meanSeam / Math.cos(phiS)] },
          thickness,
          // Away from the head, back along the knuckle towards the tangent line.
          meridian: [Math.sin(phiS), -Math.cos(phiS)],
        },
      },
      upper: null,
      landmarks: [
        { key: 'lower-inside', z: seamInside[1], diameter: 2 * seamInside[0], role: 'Seam to the transition ring (inside)', junction: 'lower' },
        { key: 'lower-outside', z: seamOutside[1], diameter: 2 * seamOutside[0], role: 'Seam to the transition ring (outside)', junction: 'lower' },
        ...crownKnuckle,
      ],
      host: headCrownHost(context, a, thickness, (rho) => zOf(rho, crown, knuckle), (rho) => zOf(rho, outsideCrown, outsideKnuckle), cavity, surfaceAt),
      meridian: [...arcPoints([xc, 0], meanKnuckle, phiS, beta, 16), ...arcPoints([0, zc], meanCrown, beta, Math.PI / 2, 32).slice(1)],
      meridianStart: s,
      notes: [],
    };
  }

  return formedHead(component, context, a, thickness, {
    outside: [
      arc(outsideTangent, onKnuckle(outsideKnuckle, beta / 2)),
      arc([0, zc + outsideCrown], onCrown(outsideCrown, crownMiddle)),
    ],
    insideTop: zc + crown,
    inside: [arc(insideTangent, onCrown(crown, crownMiddle)), arc([a, 0], onKnuckle(knuckle, beta / 2))],
    insideUp: [arc(insideTangent, onKnuckle(knuckle, beta / 2)), arc([0, zc + crown], onCrown(crown, crownMiddle))],
    zInside: (rho) => zOf(rho, crown, knuckle),
    zOutside: (rho) => zOf(rho, outsideCrown, outsideKnuckle),
    surfaceAt,
    tangentSurface: { kind: 'torus', principalRadii: [meanKnuckle, a + thickness / 2] },
    // The knuckle's mid-surface up to where the crown takes over, then the crown's.
    meridian: [
      ...arcPoints([xc, 0], meanKnuckle, 0, beta, 16),
      ...arcPoints([0, zc], meanCrown, beta, Math.PI / 2, 32).slice(1),
    ],
    height: zc + outsideCrown,
    landmarks: [
      {
        key: 'crown-knuckle-inside',
        z: insideTangent[1],
        diameter: 2 * insideTangent[0],
        role: 'Crown-to-knuckle tangent line (inside)',
      },
      {
        key: 'crown-knuckle-outside',
        z: outsideTangent[1],
        diameter: 2 * outsideTangent[0],
        role: 'Crown-to-knuckle tangent line (outside)',
      },
    ],
    notes: [],
  });
};

/**
 * An ellipsoidal head of inside height `h`, whose outside is the true offset of its inside by
 * `t`. That offset is not an ellipse — the ellipse of semi-axes `a + t` and `h + t` leaves the
 * wall thinner than `t` over the knuckle — so it is drawn as one Bézier fitted to the exact
 * offset curve, the fit's error being measured and held to a millionth of the head's size.
 */
export const ellipsoidalHead: RunBuilder = (component, context) => {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const height = requireDimension(component, Sym.HEAD_HEIGHT);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const a = diameter / 2;

  const outside = ellipseOffset(a, height, thickness);
  const tolerance = Math.max(1e-4, 1e-6 * (a + height));
  let fit = fitBezier(outside.curve, 0, Math.PI / 2, 9);
  for (let degree = 11; fit.error > tolerance && degree <= 21; degree += 2) {
    fit = fitBezier(outside.curve, 0, Math.PI / 2, degree);
  }
  const notes: Note[] =
    fit.error > tolerance
      ? [
          representedNote(
            `Outside surface drawn within ${mm(fit.error)} of the true offset of the inside`,
            'outside surface',
            `the true offset of the inside, within ${mm(tolerance)}`,
            `a Bézier fit within ${mm(fit.error)}`
          ),
        ]
      : [];

  // On the inside ellipse x = a·cos u, z = h·sin u the principal radii are
  // R1 = (a²sin²u + h²cos²u)^1.5 / (a·h) and R2 = a·sqrt(h²cos²u + a²sin²u) / h. An offset
  // surface shares its centres of curvature, so the mid-surface's are both larger by t/2.
  const radiiAt = (u: number): WallSurface => {
    const q = a * a * Math.sin(u) ** 2 + height * height * Math.cos(u) ** 2;
    return {
      kind: 'ellipsoid',
      principalRadii: [q ** 1.5 / (a * height) + thickness / 2, (a * Math.sqrt(q)) / height + thickness / 2],
    };
  };
  const middle = ellipseOffset(a, height, thickness / 2);

  return formedHead(component, context, a, thickness, {
    outside: [{ kind: 'bezier', to: [0, height + thickness], controls: fit.controls.slice(1, -1) }],
    insideTop: height,
    inside: [{ kind: 'ellipse', to: [a, 0], radiusR: a, radiusZ: height, counterClockwise: false }],
    insideUp: [{ kind: 'ellipse', to: [0, height], radiusR: a, radiusZ: height, counterClockwise: true }],
    zInside: (rho) => (rho < a ? height * Math.sqrt(1 - (rho / a) ** 2) : 0),
    zOutside: (rho) => (rho < a + thickness ? outside.curve.point(outside.parameterAt(rho))[1] : 0),
    surfaceAt: (rho) => radiiAt(outside.parameterAt(rho)),
    tangentSurface: radiiAt(0),
    meridian: Array.from({ length: 49 }, (_, i) => middle.curve.point((Math.PI / 2) * (i / 48))),
    height: height + thickness,
    landmarks: [],
    notes,
  });
};

/**
 * What makes a flat end other than a plain plate, by the symbol that says so. Each changes a
 * different thing — the corner, the rim, the back face, the middle — and no rule sizes two at once.
 */
const FLAT_HEAD_VARIANTS = [
  Sym.RELIEF_GROOVE_RADIUS,
  Sym.KNUCKLE_RADIUS,
  Sym.RADIAL_STIFFENER_COUNT,
  Sym.ANNULUS_INSIDE_DIAMETER,
] as const;

/** A flat end: a plate of thickness `t`, drawn to the outside diameter of what it closes. */
export const flatHead: RunBuilder = (component, context) => {
  const variants = FLAT_HEAD_VARIANTS.filter((symbol) => optionalDimension(component, symbol) !== undefined);
  if (variants.length > 1) {
    throw new BuildError(
      component,
      `states ${variants.map((v) => v.replace(/_/g, ' ')).join(' and ')}, which belong to different flat ends`,
      scope('out_of_scope', variants[1], `one of ${FLAT_HEAD_VARIANTS.join(', ')}`, variants.join(', '))
    );
  }
  if (variants[0] === Sym.RELIEF_GROOVE_RADIUS) return reliefGrooveFlatHead(component, context);
  if (variants[0] === Sym.KNUCKLE_RADIUS) return knuckledRimFlatHead(component, context);
  if (variants[0] === Sym.RADIAL_STIFFENER_COUNT) return stiffenedFlatHead(component, context);
  if (variants[0] === Sym.ANNULUS_INSIDE_DIAMETER) return annularFlatHead(component, context);
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const a = diameter / 2;
  const rim = Math.max(a, context.neighbourOutsideRadius ?? a);

  return {
    solid: context.kernel.revolve({
      start: [0, 0],
      steps: [line(rim, 0), line(rim, thickness), line(0, thickness)],
    }),
    height: thickness,
    // The plate's mid-surface runs out to its rim.
    lower: { insideDiameter: diameter, outsideDiameter: 2 * rim, wall: { surface: PLANE, thickness, meridian: [1, 0] } },
    upper: null,
    landmarks: [
      { key: 'lower-rim', z: 0, diameter: 2 * rim, role: 'Plate rim (inner face)', junction: 'lower' },
      { key: 'upper-rim', z: thickness, diameter: 2 * rim, role: 'Plate rim (outer face)' },
    ],
    host: headCrownHost(
      context,
      a,
      thickness,
      () => 0,
      () => thickness,
      () => cavityProfile(a, a / 4, [line(0, 0)]),
      () => PLANE
    ),
    // The plate's mid-plane, from over the wall it closes in to the axis.
    meridian: [
      [(a + rim) / 2, thickness / 2],
      [0, thickness / 2],
    ],
    notes: [],
  };
};

/**
 * CODAP C3.2.6, Figure C3.2.6: a flat head with a peripheral relief groove. The plate is `e_f`
 * thick and carries a spigot as thick as the shell, `e_s`, which is butt-welded to it; the groove
 * is cut into the PRESSURE face, its outer wall flush with the bore, so the metal left over it is
 * `e_r`, measured from the outer face. The groove relieves the corner a welded flat end would
 * have, which is why C3.2.6 credits it with C2's global plastic adaptation.
 *
 * `e_s` is the course's, read off the neighbour: the spigot exists to meet it.
 */
function reliefGrooveFlatHead(component: ComponentDefinition, context: RunContext): ReturnType<RunBuilder> {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const groove = requireDimension(component, Sym.RELIEF_GROOVE_RADIUS);
  const remaining = requireDimension(component, Sym.GROOVE_REMAINING_THICKNESS);
  const a = diameter / 2;
  const neighbour = context.neighbourOutsideRadius;
  if (neighbour === undefined || neighbour <= a) {
    throw new BuildError(
      component,
      'has a relief groove, and its spigot is as thick as the course it is welded to, which it has none of',
      scope('out_of_scope', 'neighbour', 'a course whose outside radius is larger than the bore', neighbour === undefined ? 'none' : mm(neighbour))
    );
  }
  const shell = neighbour - a;
  if (remaining >= thickness) {
    throw new BuildError(
      component,
      `leaves ${mm(remaining)} at the bottom of its groove in a ${mm(thickness)} plate`,
      scope('out_of_scope', Sym.GROOVE_REMAINING_THICKNESS, `< ${mm(thickness)}, the plate`, mm(remaining))
    );
  }
  if (thickness - remaining < groove) {
    throw new BuildError(
      component,
      `has a groove of ${mm(groove)} radius only ${mm(thickness - remaining)} deep`,
      scope('out_of_scope', 'groove depth e_f − e_r', `≥ ${mm(groove)}, its radius: drawn as a half-round`, mm(thickness - remaining))
    );
  }
  if (2 * groove >= a) {
    throw new BuildError(component, `has a groove ${mm(2 * groove)} wide in a ${mm(diameter)} bore`, scope('out_of_scope', Sym.RELIEF_GROOVE_RADIUS, `< ${mm(a / 2)}`, mm(groove)));
  }

  // The spigot below the plate: Figure C3.2.6 draws it about as long as the shell is thick.
  const spigot = Math.max(shell, groove);
  const outer = a + shell;
  const top = spigot + thickness;
  const bottom = top - remaining;
  const centre = bottom - groove;
  const inner = a - 2 * groove;
  const slot = centre - spigot > 1e-9 ? [line(inner, centre)] : [];
  const notes: Note[] = [
    note(
      `The spigot below the plate is drawn ${mm(spigot)} long: Figure C3.2.6 does not dimension it`,
      undefined,
      scope('assumed', 'spigot length', 'not dimensioned by C3.2.6', mm(spigot))
    ),
    representedNote(
      'The groove is drawn as a half-round of r_d on a straight slot to the pressure face',
      'relief groove shape',
      'Figure C3.2.6',
      `a half-round of ${mm(groove)} on a slot ${mm(centre - spigot)} deep`,
      true
    ),
  ];

  return {
    solid: context.kernel.revolve({
      start: [a, 0],
      steps: [line(outer, 0), line(outer, top), line(0, top), line(0, spigot), line(inner, spigot), ...slot, arc([a, centre], [a - groove, bottom])],
    }),
    height: top,
    lower: {
      insideDiameter: diameter,
      outsideDiameter: 2 * outer,
      straightLength: spigot,
      wall: { surface: cylinderSurface(a + shell / 2), thickness: shell, meridian: DOWN },
    },
    upper: null,
    landmarks: [
      ...junctionLandmarks('lower', 0, diameter, 2 * outer, 'Spigot end'),
      { key: 'groove-bottom', z: bottom, diameter: 2 * (a - groove), role: 'Relief groove bottom (e_r)' },
      { key: 'upper-rim', z: top, diameter: 2 * outer, role: 'Plate rim (outer face)' },
    ],
    host: headCrownHost(
      context,
      inner,
      thickness,
      () => spigot,
      () => top,
      () => cavityProfile(a, a / 4, [line(a, centre), arc([inner, centre], [a - groove, bottom]), ...(slot.length ? [line(inner, spigot)] : []), line(0, spigot)]),
      () => PLANE
    ),
    // Up the spigot's mid-wall, then along the plate's mid-plane to the axis.
    meridian: [
      [a + shell / 2, 0],
      [a + shell / 2, spigot + thickness / 2],
      [0, spigot + thickness / 2],
    ],
    notes,
  };
}

/**
 * EN 13445-3 §10.4.3, Figure 10.4-1: a flat end with a knuckled rim — a plate dished down at its
 * edge through a knuckle of inside radius `r` onto a straight flange, butt-welded to the shell. A
 * torispherical head whose crown radius has gone to infinity, so it is drawn as one: the knuckle
 * centred on the tangent line, the crown a plane. §10.4.2.2 a) wants r ≥ e_s and r ≥ 1.3·e_af;
 * the plate is drawn as thick as its knuckle, which the clause allows (e ≥ e_af).
 */
function knuckledRimFlatHead(component: ComponentDefinition, context: RunContext): ReturnType<RunBuilder> {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const knuckle = requireDimension(component, Sym.KNUCKLE_RADIUS);
  const a = diameter / 2;
  if (knuckle >= a) {
    throw new BuildError(
      component,
      `has a knuckle radius (${mm(knuckle)}) as large as its radius`,
      scope('out_of_scope', Sym.KNUCKLE_RADIUS, `< ${mm(a)}, the inside radius`, mm(knuckle))
    );
  }
  if (knuckle < 1.3 * thickness) {
    throw new BuildError(
      component,
      `has a knuckle of ${mm(knuckle)} on a ${mm(thickness)} plate`,
      scope('out_of_scope', Sym.KNUCKLE_RADIUS, `≥ 1.3·e = ${mm(1.3 * thickness)}, EN 13445-3 10.4.2.2 a)`, mm(knuckle))
    );
  }
  const shell = context.neighbourOutsideRadius === undefined ? undefined : context.neighbourOutsideRadius - a;
  if (shell !== undefined && shell > 0 && knuckle < shell) {
    throw new BuildError(
      component,
      `has a knuckle of ${mm(knuckle)} on a ${mm(shell)} shell`,
      scope('out_of_scope', Sym.KNUCKLE_RADIUS, `≥ e_s = ${mm(shell)}, EN 13445-3 10.4.2.2 a)`, mm(knuckle))
    );
  }

  const xc = a - knuckle;
  const outer = knuckle + thickness;
  const meanKnuckle = knuckle + thickness / 2;
  const at45 = (radius: number): Point2 => [xc + radius * Math.SQRT1_2, radius * Math.SQRT1_2];
  const zOf = (rho: number, radius: number): number =>
    rho <= xc ? radius : Math.sqrt(Math.max(0, radius ** 2 - (rho - xc) ** 2));
  const surfaceAt = (rho: number): WallSurface => {
    if (rho <= xc) return PLANE;
    const cos = Math.min(1, Math.max(1e-9, (rho - xc) / meanKnuckle));
    return { kind: 'torus', principalRadii: [meanKnuckle, rho / cos] };
  };

  return formedHead(component, context, a, thickness, {
    outside: [arc([xc, outer], at45(outer)), line(0, outer)],
    insideTop: knuckle,
    inside: [line(xc, knuckle), arc([a, 0], at45(knuckle))],
    insideUp: [arc([xc, knuckle], at45(knuckle)), line(0, knuckle)],
    zInside: (rho) => zOf(rho, knuckle),
    zOutside: (rho) => zOf(rho, outer),
    surfaceAt,
    tangentSurface: { kind: 'torus', principalRadii: [meanKnuckle, a + thickness / 2] },
    // The knuckle's mid-surface up to the plate, then the plate's mid-plane to the axis.
    meridian: [...arcPoints([xc, 0], meanKnuckle, 0, Math.PI / 2, 16), [0, meanKnuckle]],
    height: outer,
    landmarks: [
      { key: 'knuckle-flat-inside', z: knuckle, diameter: 2 * xc, role: 'Knuckle-to-plate tangent line (inside)' },
      { key: 'knuckle-flat-outside', z: outer, diameter: 2 * xc, role: 'Knuckle-to-plate tangent line (outside)' },
    ],
    notes: [],
  });
}

/**
 * EN 13445-3 §21, Figures 21.2-1 to 21.2-4: a flat end stiffened by `n_V` radial ribs on its outer
 * face, `h` high and `e_R` thick, welded at the middle to a central ring of outside diameter `d_1`
 * and wall `e_C` — or to a solid core when `e_C` is not stated. The plate is drawn to `d_4` where
 * it overhangs the shell (Figure 21.2-1 a), otherwise to the shell's outside (b); bolted, it sits
 * on its flange as `flat_head.bolted` does. Each rib runs from the ring to the plate's rim and is
 * chamfered at its outer end, which §21.1 allows and does not dimension.
 */
function stiffenedFlatHead(component: ComponentDefinition, context: RunContext): ReturnType<RunBuilder> {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const count = requireDimension(component, Sym.RADIAL_STIFFENER_COUNT);
  const height = requireDimension(component, Sym.RADIAL_STIFFENER_HEIGHT);
  const rib = requireDimension(component, Sym.RADIAL_STIFFENER_THICKNESS);
  const centre = requireDimension(component, Sym.CENTRAL_RING_DIAMETER);
  const ringWall = optionalDimension(component, Sym.CENTRAL_RING_THICKNESS);
  const plate = optionalDimension(component, Sym.PLATE_OUTSIDE_DIAMETER);
  const a = diameter / 2;
  if (!Number.isInteger(count) || count < 3 || count > 24) {
    throw new BuildError(
      component,
      `has ${count} radial stiffeners`,
      scope('out_of_scope', Sym.RADIAL_STIFFENER_COUNT, 'a whole number from 3 to 24, EN 13445-3 21.1', `${count}`)
    );
  }
  const reach = Math.max(a, context.neighbourOutsideRadius ?? a);
  if (plate !== undefined && plate / 2 < reach) {
    throw new BuildError(
      component,
      `is ${mm(plate)} across and does not cover the ${mm(2 * reach)} it closes`,
      scope('out_of_scope', Sym.PLATE_OUTSIDE_DIAMETER, `≥ ${mm(2 * reach)}`, mm(plate))
    );
  }
  const rim = plate === undefined ? reach : plate / 2;
  const core = centre / 2;
  if (rim - core <= height) {
    throw new BuildError(
      component,
      `leaves its ribs ${mm(rim - core)} between a ${mm(centre)} ring and the rim, no longer than they are high`,
      scope('out_of_scope', Sym.CENTRAL_RING_DIAMETER, `< ${mm(2 * (rim - height))}`, mm(centre))
    );
  }
  if (count * rib >= Math.PI * centre) {
    throw new BuildError(
      component,
      `has ${count} ribs of ${mm(rib)} round a ${mm(centre)} ring, which they overlap`,
      scope('out_of_scope', Sym.RADIAL_STIFFENER_THICKNESS, `< ${mm((Math.PI * centre) / count)}, the ring's circumference over n_V`, mm(rib))
    );
  }
  if (ringWall !== undefined && ringWall >= core) {
    throw new BuildError(component, `has a central ring of ${mm(centre)} with a ${mm(ringWall)} wall`, scope('out_of_scope', Sym.CENTRAL_RING_THICKNESS, `< ${mm(core)}`, mm(ringWall)));
  }

  const { kernel } = context;
  const top = thickness + height;
  // The chamfer drops the rib's outer end to 40 % of its height over 60 % of it, at 45°.
  const chamfer = 0.6 * height;
  const outline: Profile = {
    start: [core - rib, thickness],
    steps: [line(rim, thickness), line(rim, top - chamfer), line(rim - chamfer, top), line(core - rib, top)],
  };
  // Started inside the ring and cut back to its outside, so every rib sits on it.
  const coreSolid = kernel.tube({ origin: [0, 0, 0], axis: [0, 0, 1] }, 0, core, thickness - 1, top + 1);
  const ribs = Array.from({ length: count }, (_, k) =>
    kernel.cut(radialPlate(kernel, outline, rim, [thickness, top], rib, (k * 360) / count), [coreSolid])
  );
  const ring = kernel.tube({ origin: [0, 0, 0], axis: [0, 0, 1] }, ringWall === undefined ? 0 : core - ringWall, core, thickness, top);

  return {
    solid: kernel.revolve({ start: [0, 0], steps: [line(rim, 0), line(rim, thickness), line(0, thickness)] }),
    extraSolids: [ring, ...ribs],
    height: top,
    // Welded where the shell meets it, however far the plate overhangs.
    lower: { insideDiameter: diameter, outsideDiameter: 2 * reach, wall: { surface: PLANE, thickness, meridian: [1, 0] } },
    upper: null,
    landmarks: [
      { key: 'lower-rim', z: 0, diameter: 2 * reach, role: 'Plate on the shell (inner face)', junction: 'lower' },
      { key: 'upper-rim', z: thickness, diameter: 2 * rim, role: 'Plate rim (outer face, d_4)' },
      { key: 'central-ring', z: thickness, diameter: centre, role: ringWall === undefined ? 'Central core (d_1)' : 'Central ring (d_1)' },
    ],
    host: headCrownHost(context, a, thickness, () => 0, () => thickness, () => cavityProfile(a, a / 4, [line(0, 0)]), () => PLANE),
    meridian: [
      [(a + rim) / 2, thickness / 2],
      [0, thickness / 2],
    ],
    notes: [
      note(
        `The ribs' outer ends are chamfered over ${mm(chamfer)}: §21.1 allows a chamfer and does not dimension it`,
        undefined,
        scope('assumed', 'rib chamfer', 'not dimensioned by EN 13445-3 21.1', `45° over ${mm(chamfer)}`)
      ),
      representedNote(
        'The rib-to-plate and rib-to-ring welds (§21.7, continuous or intermittent) are not drawn',
        'rib welds',
        'fillet or partial penetration, sized by §21.7',
        'the rib standing on the plate',
        true
      ),
    ],
  };
}

/**
 * EN 13445-3 §10.7.3: an annular flat end — a plate between two concentric shells, its outer edge
 * on the course below and its bore `D_Y` on the narrower course above. §10.7.3 sizes it as a
 * rectangular plate of width (D_X − D_Y)/2 supported on both edges, so both are ports. The inner
 * shell is drawn standing on the plate's outer face; one passing through it is not drawn.
 */
function annularFlatHead(component: ComponentDefinition, context: RunContext): ReturnType<RunBuilder> {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const bore = requireDimension(component, Sym.ANNULUS_INSIDE_DIAMETER);
  if (bore >= diameter) {
    throw new BuildError(
      component,
      `has a bore of ${mm(bore)} in a ${mm(diameter)} end`,
      scope('out_of_scope', Sym.ANNULUS_INSIDE_DIAMETER, `< ${mm(diameter)}, D_X`, mm(bore))
    );
  }
  const a = diameter / 2;
  const b = bore / 2;
  const rim = Math.max(a, context.neighbourOutsideRadius ?? a);
  const inner = context.aboveOutsideRadius;
  if (inner !== undefined && inner >= a) {
    throw new BuildError(
      component,
      `carries a course ${mm(2 * inner)} across in a ${mm(diameter)} end, leaving no annulus`,
      scope('out_of_scope', 'outside diameter of the course above', `< ${mm(diameter)}, D_X`, mm(2 * inner))
    );
  }
  const notes: Note[] = [
    representedNote(
      'The inner shell is drawn standing on the plate\'s outer face, its bore flush with the plate\'s; one passing through the plate is not drawn',
      'inner shell',
      'through or onto the plate',
      'standing on its outer face'
    ),
  ];
  const innerOutside = inner ?? b + thickness;
  if (inner === undefined) {
    notes.push(
      note(
        `No course stands in the bore: the upper port is drawn as a wall ${mm(thickness)} thick`,
        undefined,
        scope('assumed', 'inner shell wall', 'the course above', mm(thickness))
      )
    );
  }

  return {
    solid: context.kernel.revolve({ start: [b, 0], steps: [line(rim, 0), line(rim, thickness), line(b, thickness)] }),
    height: thickness,
    lower: { insideDiameter: diameter, outsideDiameter: 2 * rim, wall: { surface: PLANE, thickness, meridian: [1, 0] } },
    upper: { insideDiameter: bore, outsideDiameter: 2 * innerOutside, wall: { surface: PLANE, thickness, meridian: [-1, 0] } },
    landmarks: [
      { key: 'lower-rim', z: 0, diameter: 2 * rim, role: 'Plate rim (inner face)', junction: 'lower' },
      { key: 'upper-rim', z: thickness, diameter: 2 * rim, role: 'Plate rim (outer face)' },
      ...junctionLandmarks('upper', thickness, bore, 2 * innerOutside, 'Plate bore (D_Y)'),
    ],
    // The plate's mid-plane, from over the outer wall to over the inner one.
    meridian: [
      [(a + rim) / 2, thickness / 2],
      [(b + innerOutside) / 2, thickness / 2],
    ],
    notes,
  };
}

/**
 * A bolted flange: a ring of bore `B`, outside diameter `A` and thickness `t`, with its hub
 * when `g1` and `h` are stated. The hub faces the course the flange is welded to.
 */
export const flange: RunBuilder = (component, context) => {
  const bore = requireDimension(component, Sym.FLANGE_BORE);
  const outsideDiameter = requireDimension(component, Sym.FLANGE_OUTSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  if (outsideDiameter <= bore) {
    throw new BuildError(
      component,
      `has an outside diameter no larger than its bore`,
      scope('out_of_scope', Sym.FLANGE_OUTSIDE_DIAMETER, `> ${mm(bore)}, the bore`, mm(outsideDiameter))
    );
  }
  const hubLarge = optionalDimension(component, Sym.HUB_LARGE_END_THICKNESS);
  const hubLength = optionalDimension(component, Sym.HUB_LENGTH);
  const hubSmall = optionalDimension(component, Sym.HUB_SMALL_END_THICKNESS) ?? hubLarge;

  const b = bore / 2;
  const A = outsideDiameter / 2;
  const hasHub = hubLarge !== undefined && hubLength !== undefined && hubSmall !== undefined;
  const height = thickness + (hasHub ? hubLength : 0);

  const steps: ProfileStep[] = [line(A, 0), line(A, thickness)];
  if (hasHub) {
    steps.push(line(b + hubLarge, thickness), line(b + hubSmall, height));
  }
  steps.push(line(b, height));

  let solid = context.kernel.revolve({ start: [b, 0], steps });
  const hubDown = hasHub && context.hubDown === true;
  if (hubDown) {
    solid = context.kernel.translate(context.kernel.flip(solid), [0, 0, height]);
  }

  // The ring's face is bolted; the hub's small end is welded to its course.
  const ringEnd = (meridian: Point2) => ({
    insideDiameter: bore,
    outsideDiameter,
    face: true,
    wall: { surface: PLANE, thickness: A - b, meridian },
  });
  const hubEnd = (meridian: Point2) =>
    hasHub
      ? {
          insideDiameter: bore,
          outsideDiameter: bore + 2 * hubSmall,
          wall: { surface: cylinderSurface(b + hubSmall / 2), thickness: hubSmall, meridian },
        }
      : ringEnd(meridian);
  const lower = hubDown ? hubEnd(DOWN) : ringEnd(DOWN);
  const upper = hubDown ? ringEnd(UP) : hubEnd(UP);

  const notes: Note[] = [];
  if (!hasHub && component.kind === 'integral_flange') {
    notes.push(assumedNote('No hub stated — drawn as a plain ring', Sym.HUB_LARGE_END_THICKNESS, 'no hub, a plain ring'));
  }
  if (component.dimensions[Sym.BOLT_COUNT] !== undefined) {
    notes.push(
      notBuiltNote('Its bolt holes are not drawn', Sym.BOLT_COUNT, `${component.dimensions[Sym.BOLT_COUNT]} bolts`, component.kind, true)
    );
  }

  return {
    solid,
    height,
    lower,
    upper,
    landmarks: [
      ...junctionLandmarks('lower', 0, bore, lower.outsideDiameter, 'Flange face'),
      ...junctionLandmarks('upper', height, bore, upper.outsideDiameter, 'Flange face'),
    ],
    meridian: [
      [(bore + lower.outsideDiameter) / 4, 0],
      [(bore + upper.outsideDiameter) / 4, height],
    ],
    notes,
  };
};

/** The run builders, by `ComponentType` wire value. A kind absent here is not drawn yet. */
/** A pipe's bore from what its code states — D_o and t_n — refused where the wall leaves none. */
function pipeBore(component: ComponentDefinition): { outsideDiameter: number; thickness: number; insideDiameter: number } {
  const outsideDiameter = requireDimension(component, Sym.PIPE_OUTSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  if (!(2 * thickness < outsideDiameter)) {
    throw new BuildError(
      component,
      `has a ${mm(thickness)} wall on a ${mm(outsideDiameter)} pipe, which leaves no bore`,
      scope('out_of_scope', Sym.THICKNESS, `< ${mm(outsideDiameter / 2)}, half of D_o`, mm(thickness))
    );
  }
  return { outsideDiameter, thickness, insideDiameter: outsideDiameter - 2 * thickness };
}

/**
 * A straight pipe — RCC-M C3641: a course stated on its OUTSIDE diameter, because C3641.1's
 * t_m = P·D_o/(2(S + y·P)) + A reads D_o; the wall `t_n` lies inward from it. Drawn as the
 * cylindrical course with that bore, so everything a course offers — a host for a branch, a
 * junction to a neighbour — a pipe offers too.
 */
export const pipeSegment: RunBuilder = (component, context) => {
  const { insideDiameter } = pipeBore(component);
  return cylindricalShell({ ...component, dimensions: { ...component.dimensions, [Sym.INSIDE_DIAMETER]: insideDiameter } }, context);
};

/**
 * A pipe bend — RCC-M C3642: the tube D_o by t_n swept through α on the radius R to its
 * centreline. Its lower end sits on the run's axis like any course's, the bore square to Z, and
 * it turns towards +X (azimuth 0) in the XZ plane. Its outlet is a frame of its own (`outlet`):
 * the run carries on along it, so a pipe after the bend is welded to the outlet and a second bend
 * turns again, in the same plane. R must clear the tube's own outside radius
 * — below it the intrados folds through itself, which is a torus no bend can be.
 */
export const pipeBend: RunBuilder = (component, context) => {
  const { kernel } = context;
  const { outsideDiameter, thickness, insideDiameter } = pipeBore(component);
  const R = requireDimension(component, Sym.PIPE_BEND_RADIUS);
  const angle = requireDimension(component, Sym.PIPE_BEND_ANGLE);
  const ro = outsideDiameter / 2;
  const ri = insideDiameter / 2;
  if (!(R > ro)) {
    throw new BuildError(component, `bends on R = ${mm(R)}, inside its own ${mm(ro)} outside radius`, scope('out_of_scope', Sym.PIPE_BEND_RADIUS, `> ${mm(ro)}, D_o/2`, mm(R)));
  }
  if (!(angle > 0 && angle <= 180)) {
    throw new BuildError(component, `turns through ${angle}°`, scope('out_of_scope', Sym.PIPE_BEND_ANGLE, '0° < α ≤ 180°', `${angle}°`));
  }

  // The tube about Z: a circle of radius r centred at (R, 0) in the meridian half-plane, revolved.
  const torus = (r: number) =>
    kernel.revolve({ start: [R, -r], steps: [arc([R, r], [R + r, 0]), arc([R, -r], [R - r, 0])] });
  const tube = kernel.cut(torus(ro), [torus(ri)]);
  // The wedge it is cut to: from azimuth 0 to α, in steps no wider than 45° so each chord clears the tube.
  const reach = (R + ro) / Math.cos((22.5 * Math.PI) / 180) + 10;
  const steps = Math.max(1, Math.ceil(angle / 45));
  const fan: ProfileStep[] = [];
  for (let k = 0; k <= steps; k++) {
    const theta = (angle * k * DEG) / steps;
    fan.push({ kind: 'line', to: [reach * Math.cos(theta), reach * Math.sin(theta)] });
  }
  const wedge = kernel.extrude({ start: [0, 0], steps: fan }, -ro - 10, ro + 10);
  // In the torus frame the bend starts at (R, 0, 0) heading +Y with its centre at the origin. Moved
  // so the start is the run's origin heading +Z, with the centre of the bend at (+R, 0, 0).
  const bend = kernel.rotateZ(kernel.rotate(kernel.translate(kernel.intersect(tube, wedge), [-R, 0, 0]), 90, [1, 0, 0]), 180);

  const rad = angle * DEG;
  const height = rad <= Math.PI / 2 ? R * Math.sin(rad) : R;
  const surface = cylinderSurface(ri + thickness / 2);
  const [c, s] = [Math.cos(rad), Math.sin(rad)];
  return {
    solid: bend,
    height,
    lower: { insideDiameter, outsideDiameter, wall: { surface, thickness, meridian: DOWN } },
    // The outlet, in the frame the run carries on in: where the centreline ends, R(1 − cos α) across
    // and R·sin α up, heading (sin α, 0, cos α) — a turn of α about Y. The next part stands on it.
    upper: { insideDiameter, outsideDiameter, wall: { surface, thickness, meridian: UP } },
    outlet: {
      origin: [R * (1 - c), 0, R * s],
      matrix: [
        [c, 0, s],
        [0, 1, 0],
        [-s, 0, c],
      ],
    },
    // Only the inlet's circles are on the run's axis; the outlet's are named in its own frame by the port.
    landmarks: junctionLandmarks('lower', 0, insideDiameter, outsideDiameter, 'Bend end'),
    // Not a body of revolution about the run's axis: only its lower circle lies on the run's meridian.
    meridian: [[ri + thickness / 2, 0]],
    notes: [],
  };
};

/**
 * A valve body — RCC-M C3540: in the line, at the bore d_m near its weld ends and its minimum body
 * wall. C3540 judges it on its pressure series and bore (Table C3542.1), never on a shape, so it
 * is drawn as the short thick course those two fix — a globe or gate outline would be a drawing
 * choice the engine reads nothing of. Its face-to-face length is `course_length`, drawn one bore
 * long and noted where not stated; the rating table and the local bore are the engine's.
 */
export const valveBody: RunBuilder = (component, context) => cylindricalShell(component, context);

/**
 * A concentric butt-welding reducer — RCC-M B3683.6 b): the large end D_1 × t_1 (the pipe's D_o
 * and thickness) at the bottom, a cylinder over L_1, the knuckle r turning to the cone at α to the
 * axis, the flare r_f turning back, and the small end D_2 × t_2 over L_2. Every radius is the
 * mid-surface's; the wall is t_1 through the knuckle, t_2 through the flare, and tapers along the
 * cone between them, its two faces drawn straight. A knuckle or flare not stated is a sharp corner
 * on the mid-surface — its outer face then rounds at t/2, its inner face meets in a corner.
 *
 * L_1 and L_2 are B3683.6's own lengths. Where they are not stated, a stated course_length is
 * shared out between them, and failing that they are drawn zero and say so. weld_offset (δ) and
 * test_pressure are the engine's.
 */
export const pipeReducer: RunBuilder = (component, context) => {
  const { outsideDiameter: d1, thickness: t1 } = pipeBore(component);
  const d2 = requireDimension(component, Sym.REDUCER_SMALL_OUTSIDE_DIAMETER);
  const t2 = requireDimension(component, Sym.REDUCER_SMALL_THICKNESS);
  const degrees = requireDimension(component, Sym.HALF_APEX_ANGLE);
  if (!(d2 < d1)) {
    throw new BuildError(component, `reduces from ${mm(d1)} to ${mm(d2)}`, scope('out_of_scope', Sym.REDUCER_SMALL_OUTSIDE_DIAMETER, `< ${mm(d1)}, the large end's D_o`, mm(d2)));
  }
  if (!(2 * t2 < d2)) {
    throw new BuildError(component, `has a ${mm(t2)} small-end wall on a ${mm(d2)} end, which leaves no bore`, scope('out_of_scope', Sym.REDUCER_SMALL_THICKNESS, `< ${mm(d2 / 2)}`, mm(t2)));
  }
  if (!(degrees > 0 && degrees < 60)) {
    throw new BuildError(component, `has a cone at ${degrees}°`, scope('out_of_scope', Sym.HALF_APEX_ANGLE, '0° < α < 60°, B3683.6', `${degrees}°`));
  }
  const notes: Note[] = [];
  const corner = (symbol: string, what: string): number => {
    const value = optionalDimension(component, symbol);
    if (value !== undefined) return value;
    notes.push(assumedNote(`${what} not stated — drawn sharp on the mid-surface`, symbol, '0'));
    return 0;
  };
  const r = corner(Sym.KNUCKLE_RADIUS, 'Knuckle radius');
  const rf = corner(Sym.FLARE_RADIUS, 'Flare radius');

  const a = degrees * DEG;
  const [s, c] = [Math.sin(a), Math.cos(a)];
  const rm1 = (d1 - t1) / 2;
  const rm2 = (d2 - t2) / 2;
  // The mid-surface, from the top of L_1: the knuckle ends at k, the flare starts at f.
  const k: Point2 = [rm1 - r + r * c, r * s];
  const fr = rm2 + rf - rf * c;
  const cone = (k[0] - fr) / s;
  if (!(cone >= 0)) {
    throw new BuildError(
      component,
      `leaves no cone between its ${mm(r)} knuckle and ${mm(rf)} flare: they overlap by ${mm(-cone)}`,
      scope('out_of_scope', Sym.KNUCKLE_RADIUS, 'a knuckle and a flare that leave a cone between them', `${mm(r)} and ${mm(rf)}`)
    );
  }
  const f: Point2 = [fr, k[1] + cone * c];
  const transition = f[1] + rf * s;

  let l1 = optionalDimension(component, Sym.REDUCER_LARGE_END_LENGTH);
  let l2 = optionalDimension(component, Sym.REDUCER_SMALL_END_LENGTH);
  const overall = optionalDimension(component, Sym.COURSE_LENGTH);
  if (overall !== undefined && (l1 === undefined || l2 === undefined)) {
    const left = overall - transition - (l1 ?? 0) - (l2 ?? 0);
    if (!(left >= -1e-9)) {
      throw new BuildError(
        component,
        `is ${mm(overall)} long, shorter than its ${mm(transition)} transition and stated ends`,
        scope('out_of_scope', Sym.COURSE_LENGTH, `≥ ${mm(overall - left)}`, mm(overall))
      );
    }
    const share = Math.max(0, left) / (l1 === undefined && l2 === undefined ? 2 : 1);
    l1 ??= share;
    l2 ??= share;
  }
  if (l1 === undefined || l2 === undefined) {
    for (const [value, symbol, end] of [[l1, Sym.REDUCER_LARGE_END_LENGTH, 'large'], [l2, Sym.REDUCER_SMALL_END_LENGTH, 'small']] as const) {
      if (value === undefined) notes.push(assumedNote(`No cylindrical length stated at the ${end} end — drawn with none`, symbol, '0'));
    }
    l1 ??= 0;
    l2 ??= 0;
  }
  const height = l1 + transition + l2;
  if (overall !== undefined && Math.abs(overall - height) > 1e-6) {
    notes.push(
      note(
        `course_length ${mm(overall)} disagrees with L_1 + transition + L_2 = ${mm(height)}: drawn on L_1 and L_2`,
        Sym.COURSE_LENGTH,
        scope('mismatch', Sym.COURSE_LENGTH, mm(height), mm(overall))
      )
    );
  }

  // Both faces, in the part's frame: z from the bottom of L_1.
  const up = (p: Point2): Point2 => [p[0], p[1] + l1!];
  const n: Point2 = [c, s]; // the cone's outward normal
  const along = (p: Point2, u: number): Point2 => [p[0] - u * s, p[1] + u * c];
  const C1 = up([rm1 - r, 0]);
  const C2 = up([f[0] + rf * c, f[1] + rf * s]);
  const at = (centre: Point2, radius: number, angle: number): Point2 => [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)];
  const top = height;
  const zf = C2[1];
  // Outside face.
  const o2 = at(C1, r + t1 / 2, a);
  const o3: Point2 = [up(f)[0] + (t2 / 2) * n[0], up(f)[1] + (t2 / 2) * n[1]];
  const flareOuter = rf - t2 / 2;
  // Inside face.
  const i3: Point2 = [up(f)[0] - (t2 / 2) * n[0], up(f)[1] - (t2 / 2) * n[1]];
  const knuckleInner = r - t1 / 2;

  const steps: ProfileStep[] = [];
  let last: Point2 = [rm1 - t1 / 2, 0];
  const start = last;
  const to = (p: Point2) => {
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-9) steps.push(line(p[0], p[1]));
    last = p;
  };
  const round = (p: Point2, through: Point2) => {
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-9) steps.push(arc(p, through));
    last = p;
  };
  to([rm1 + t1 / 2, 0]);
  to([rm1 + t1 / 2, l1]);
  round(o2, at(C1, r + t1 / 2, a / 2));
  if (flareOuter > 1e-9) {
    to(o3);
    round([rm2 + t2 / 2, zf], at(C2, flareOuter, Math.PI + a / 2));
  } else {
    // A flare tighter than half the wall: the outside face meets the small end in a corner.
    const u = (o2[0] - (rm2 + t2 / 2)) / s;
    to(along(o2, u));
  }
  to([rm2 + t2 / 2, top]);
  to([rm2 - t2 / 2, top]);
  to([rm2 - t2 / 2, zf]);
  round(i3, at(C2, rf + t2 / 2, Math.PI + a / 2));
  if (knuckleInner > 1e-9) {
    to(at(C1, knuckleInner, a));
    round([rm1 - t1 / 2, l1], at(C1, knuckleInner, a / 2));
  } else {
    // A knuckle tighter than half the wall: the inside face meets the large end in a corner.
    const u = (i3[0] - (rm1 - t1 / 2)) / s;
    to(along(i3, u));
  }
  // The profile closes from here back down the inside of L_1 to its start.

  const meridian: Point2[] = [];
  const add = (p: Point2) => {
    const prior = meridian[meridian.length - 1];
    if (!prior || Math.hypot(p[0] - prior[0], p[1] - prior[1]) > 1e-9) meridian.push(p);
  };
  add([rm1, 0]);
  add([rm1, l1]);
  if (r > 0) arcPoints(C1, r, 0, a, 8).forEach(add);
  add(up(f));
  if (rf > 0) arcPoints(C2, rf, Math.PI + a, Math.PI, 8).forEach(add);
  add([rm2, top]);

  return {
    solid: context.kernel.revolve({ start, steps }),
    height,
    lower: { insideDiameter: d1 - 2 * t1, outsideDiameter: d1, straightLength: l1, wall: { surface: cylinderSurface(rm1), thickness: t1, meridian: DOWN } },
    upper: { insideDiameter: d2 - 2 * t2, outsideDiameter: d2, straightLength: l2, wall: { surface: cylinderSurface(rm2), thickness: t2, meridian: UP } },
    landmarks: [
      ...junctionLandmarks('lower', 0, d1 - 2 * t1, d1, 'Reducer large end'),
      ...junctionLandmarks('upper', top, d2 - 2 * t2, d2, 'Reducer small end'),
    ],
    meridian,
    notes,
  };
};

/**
 * A butt-welding tee — RCC-M B3683.9: one forged fitting in the run, D_o × t over its length,
 * with a branch outlet of its own D_o,b × T'_b. B3683.9's indices read the run's R_m/T_r and
 * nothing of the shape, so it is drawn plainly: the run as the pipe it continues (its length
 * stated, or 2·D_o, a common centre-to-end of about D_o each way), and the outlet normal to it at
 * mid-length, towards +Y (azimuth 90°, clear of the revolved run's seam at azimuth 0), its face
 * D_o/2 + D_o,b/2 from the run's axis — on an equal tee the same centre-to-end as the run. The
 * crotch is left sharp: a forging's blend is not dimensioned, and the engine reads none.
 *
 * The run's two ends meet their neighbours as a pipe's do. The outlet carries no neighbour: a run
 * is one line, so a pipe welded to the branch is a run of its own, and a fluid domain through a
 * tee is open there.
 */
export const pipeTee: RunBuilder = (component, context) => {
  const { kernel } = context;
  const { outsideDiameter, thickness } = pipeBore(component);
  const branchOutside = requireDimension(component, Sym.BRANCH_OUTSIDE_DIAMETER);
  const branchWall = requireDimension(component, Sym.BRANCH_CONNECTED_THICKNESS);
  if (!(branchOutside <= outsideDiameter)) {
    throw new BuildError(
      component,
      `has a ${mm(branchOutside)} outlet on a ${mm(outsideDiameter)} run: a tee's outlet is no larger than its run`,
      scope('out_of_scope', Sym.BRANCH_OUTSIDE_DIAMETER, `≤ ${mm(outsideDiameter)}, the run's D_o`, mm(branchOutside))
    );
  }
  if (!(2 * branchWall < branchOutside)) {
    throw new BuildError(
      component,
      `has a ${mm(branchWall)} outlet wall on a ${mm(branchOutside)} outlet, which leaves no bore`,
      scope('out_of_scope', Sym.BRANCH_CONNECTED_THICKNESS, `< ${mm(branchOutside / 2)}, half the outlet's D_o`, mm(branchWall))
    );
  }
  const notes: Note[] = [];
  let length = optionalDimension(component, Sym.COURSE_LENGTH);
  if (length === undefined) {
    length = 2 * outsideDiameter;
    notes.push(assumedNote(`Run length not stated — drawn ${mm(length)}, 2·D_o`, Sym.COURSE_LENGTH, mm(length)));
  }
  if (!(length > branchOutside)) {
    throw new BuildError(
      component,
      `is ${mm(length)} long, too short to carry a ${mm(branchOutside)} outlet`,
      scope('out_of_scope', Sym.COURSE_LENGTH, `> ${mm(branchOutside)}, the outlet's D_o`, mm(length))
    );
  }
  // The run is the pipe it continues: everything a pipe's ends offer, they offer.
  const run = pipeSegment({ ...component, dimensions: { ...component.dimensions, [Sym.COURSE_LENGTH]: length } }, context);
  const ro = outsideDiameter / 2;
  const ri = ro - thickness;
  const bo = branchOutside / 2;
  const bi = bo - branchWall;
  const reach = ro + bo;
  const axis = { origin: [0, 0, 0] as Vec3, axis: [0, 0, 1] as Vec3 };
  const outlet = { origin: [0, 0, length / 2] as Vec3, axis: [0, 1, 0] as Vec3 };
  const body = kernel.fuse(kernel.tube(axis, 0, ro, 0, length), kernel.tube(outlet, 0, bo, 0, reach));
  const solid = kernel.cut(body, [kernel.tube(axis, 0, ri, -1, length + 1), kernel.tube(outlet, 0, bi, 0, reach + 1)]);
  // Not a host: an opening in a tee is its outlet, already there.
  const { host: _host, ...asRun } = run;
  return { ...asRun, solid, notes: [...run.notes, ...notes] };
};

/**
 * A radially split volute pump casing — RCC-M C3431 to C3434, Figure C3431.1.3. Both spans lie in
 * the PLAN view: A1 from the centre to the volute's outer wall at the tongue section, A2 the larger
 * reach across the far side, at about 180°; the axial width is B, `pump_casing_width`, the B of
 * K = f(B/h) (TRESCA DBR, from the figure). The engine reads A1, A2 and K as spans of t2 and t3
 * and nothing of where the scroll is; the base circle, B and the two bores, which no check reads,
 * place it, and without them the part is not drawn and says which is missing.
 *
 * With them: a suction neck of the suction bore on the axis (its lower end is the junction to the
 * pipe below); a casing whose outer wall is the circle through A1 at the tongue (azimuth 0) and
 * A2 at 180° — the simplest closed curve through the figure's two dimensioned stations, centred
 * (A2 − A1)/2 towards the far side — B wide inside; and a discharge branch leaving tangentially at
 * the throat, between the base circle and A1, mid-width. A true scroll's spiral between the two
 * stations is not drawn: the figure dimensions it at two places only.
 */
export const pumpCasing: RunBuilder = (component, context) => {
  const { kernel } = context;
  const t = requireDimension(component, Sym.THICKNESS);
  const a1 = requireDimension(component, Sym.PUMP_VOLUTE_A1);
  const a2 = requireDimension(component, Sym.PUMP_VOLUTE_A2);
  const drawing = (symbol: string, what: string): number => {
    const value = optionalDimension(component, symbol);
    if (value === undefined) {
      throw new NotDrawnError(
        component,
        `states no ${what}: the engine needs none, and without it there is no scroll to draw that would not be invented`,
        scope('not_built', symbol, `${what}, stated`, 'not stated')
      );
    }
    return value;
  };
  const baseCircle = drawing(Sym.PUMP_BASE_CIRCLE_DIAMETER, 'base circle diameter') / 2;
  const width = drawing(Sym.PUMP_CASING_WIDTH, 'casing width B');
  const suction = drawing(Sym.PUMP_SUCTION_BORE, 'suction bore') / 2;
  const discharge = drawing(Sym.PUMP_DISCHARGE_BORE, 'discharge bore') / 2;
  const notes: Note[] = [];
  const refuse = (symbol: string, message: string, limit: string, value: number): never => {
    throw new BuildError(component, message, scope('out_of_scope', symbol, limit, mm(value)));
  };
  if (!(a1 > baseCircle)) refuse(Sym.PUMP_VOLUTE_A1, `reaches ${mm(a1)} at the tongue, inside its ${mm(2 * baseCircle)} base circle`, `> ${mm(baseCircle)}, the base circle's radius`, a1);
  if (!(a2 >= a1)) refuse(Sym.PUMP_VOLUTE_A2, `reaches ${mm(a2)} across the far side, less than A1 = ${mm(a1)} at the tongue`, `≥ ${mm(a1)}, A1`, a2);
  if (suction >= baseCircle) refuse(Sym.PUMP_SUCTION_BORE, `has a ${mm(2 * suction)} suction inside a ${mm(2 * baseCircle)} base circle`, `< ${mm(2 * baseCircle)}`, 2 * suction);
  // The throat lies between the tongue, on the base circle, and the outer wall at A1.
  const throatSpan = a1 - baseCircle;
  if (2 * discharge > Math.min(throatSpan, width)) {
    refuse(Sym.PUMP_DISCHARGE_BORE, `has a ${mm(2 * discharge)} discharge from a throat ${mm(throatSpan)} by ${mm(width)}`, `≤ ${mm(Math.min(throatSpan, width))}`, 2 * discharge);
  }

  // The outer wall: the circle through A1 at azimuth 0 and A2 at 180°.
  const offset = (a2 - a1) / 2;
  const wall = (a1 + a2) / 2;
  const neck = Math.max(suction / 2, 3 * t);
  const bottom = neck;
  const top = neck + width + 2 * t;
  const middle = (bottom + top) / 2;
  const throat = (baseCircle + a1) / 2;
  const along = { origin: [throat, 0, middle] as [number, number, number], axis: [0, 1, 0] as [number, number, number] };
  const reach = Math.sqrt(Math.max(0, (wall + t) ** 2 - (throat + offset) ** 2)) + 2 * discharge;
  const eccentric = (from: number, to: number, r: number) => kernel.tube({ origin: [-offset, 0, 0], axis: [0, 0, 1] }, 0, r, from, to);
  const onAxis = (from: number, to: number, r: number) => kernel.tube({ origin: [0, 0, 0], axis: [0, 0, 1] }, 0, r, from, to);
  const metal = [
    eccentric(bottom, top, wall + t),
    kernel.tube({ origin: [0, 0, 0], axis: [0, 0, 1] }, suction, suction + t, 0, bottom + t),
    kernel.tube(along, 0, discharge + t, 0, reach),
  ].reduce((a, b) => kernel.fuse(a, b));
  const solid = kernel.cut(metal, [eccentric(bottom + t, top - t, wall), onAxis(-1, bottom + t + 1, suction), kernel.tube(along, 0, discharge, 0, reach + 1)]);
  notes.push(
    representedNote(
      'The volute\'s outer wall is drawn as the circle through A1 at the tongue and A2 across the far side: the spiral between those two dimensioned stations is not drawn',
      'volute scroll',
      'a spiral from A1 at the tongue to A2 at about 180° and on to the throat',
      `a circle of radius ${mm(wall)} centred ${mm(offset)} towards the far side`,
      true
    )
  );
  const surface = cylinderSurface(suction + t / 2);
  return {
    solid,
    height: top,
    lower: { insideDiameter: 2 * suction, outsideDiameter: 2 * (suction + t), wall: { surface, thickness: t, meridian: DOWN } },
    // The back of the casing is closed by its cover; the discharge leaves sideways, not up the run.
    upper: null,
    landmarks: junctionLandmarks('lower', 0, 2 * suction, 2 * (suction + t), 'Suction end'),
    meridian: [
      [suction + t / 2, 0],
      [suction + t / 2, bottom],
    ],
    notes,
  };
};

export const RUN_BUILDERS: Readonly<Record<string, RunBuilder>> = {
  pump_casing: pumpCasing,
  pipe_segment: pipeSegment,
  pipe_bend: pipeBend,
  valve_body: valveBody,
  pipe_tee: pipeTee,
  pipe_reducer: pipeReducer,
  cylindrical_shell: cylindricalShell,
  conical_shell: conicalShell,
  spherical_shell: sphericalShell,
  hemispherical_head: hemisphericalHead,
  torispherical_head: torisphericalHead,
  ellipsoidal_head: ellipsoidalHead,
  flat_head: flatHead,
  integral_flange: flange,
  loose_flange: flange,
  spherically_dished_cover: sphericallyDishedCover,
  dished_cover_type_b: dishedCoverTypeB,
  dished_cover_type_c: dishedCoverTypeC,
  quick_actuating_closure: quickActuatingClosure,
  stayed_surface: stayedSurface,
  rectangular_vessel: rectangularVessel,
  obround_vessel: obroundVessel,
  octagonal_vessel: octagonalVessel,
  dished_cover_type_d: dishedCoverTypeD,
  clamped_connection: clampedConnection,
  ...CONVOLUTED_BUILDERS,
  ...TUBESHEET_BUILDERS,
  ...TANK_BUILDERS,
  eccentric_conical_shell: eccentricConicalShell,
  forged_transition_ring: forgedTransitionRing,
};

export function isRunKindDrawn(component: ComponentDefinition): boolean {
  return component.kind in RUN_BUILDERS;
}
