// RCC-M Volume J's vertical storage tank: the flat bottom the first course stands on, the two
// self-supporting roofs that sit on the last, and J 3252.2's "autres formes de fonds", a conical
// or a dished bottom — TRESCA DBR's TANK_FLAT_BOTTOM, TANK_CONICAL_ROOF, TANK_DOME_ROOF,
// TANK_CONICAL_BOTTOM and TANK_DISHED_BOTTOM.
//
// The flat bottom is a plate under the first course, projecting past it; a roof is a plate laid on
// the top of the last course, with its curb angle outside. So each states, as its junction, the
// annulus of the course it SITS on — the course's own bore and outside — and keeps what overhangs
// as landmarks: nothing is tapered to meet it. A shaped bottom is a roof's geometry without the
// curb, its end cut square at the course's outside face, and that end and the course's are the two
// faces of its full penetration butt weld.
//
// Every one is drawn in its own frame like a head, the course's end at z = 0: a roof crown up, the
// flat bottom as a plate from z = 0 to t, a shaped bottom crown up like a roof. The assembly turns
// a bottom over when it closes the bottom of the run, so the course stands on the flat bottom's
// upper face and a shaped bottom's apex or crown points down.
import {
  BuildError,
  Sym,
  assumedNote,
  note,
  notBuiltNote,
  optionalDimension,
  representedNote,
  requireDimension,
  scope,
  type ComponentDefinition,
  type Note,
} from '../definition.ts';
import type { Point2, Profile, ProfileStep, Solid, Vec3 } from '../kernel/GeometryKernel.ts';
import type { HostFrame, HostSurface, Landmark, RunBuilder, RunContext, WallAt, WallSurface } from './types.ts';
import { PLANE, sphereSurface } from './walls.ts';

const DEG = Math.PI / 180;

const line = (r: number, z: number): ProfileStep => ({ kind: 'line', to: [r, z] });

const arc = (to: Point2, through: Point2): ProfileStep => ({ kind: 'arc', to, through });

const mm = (value: number): string => `${Number(value.toPrecision(5))} mm`;

/** The two circles of the course end a part sits on or under, inside and outside. */
function seatLandmarks(z: number, insideDiameter: number, outsideDiameter: number, role: string): Landmark[] {
  return [
    { key: 'lower-inside', z, diameter: insideDiameter, role: `${role} (inside)`, junction: 'lower' },
    { key: 'lower-outside', z, diameter: outsideDiameter, role: `${role} (outside)`, junction: 'lower' },
  ];
}

/**
 * What a closure of the tank offers a nozzle set into it: a frame square to the axis at radius
 * `rho` on its outside, and the wall crossed there. Every one is a true offset of its inside, so
 * the wall is `t` thick along the normal.
 */
function closureHost(
  context: RunContext,
  insideRadius: number,
  thickness: number,
  zInside: (rho: number) => number,
  zOutside: (rho: number) => number,
  cavity: Profile,
  surfaceAt: (rho: number) => WallSurface
): HostSurface {
  let cached: Solid | undefined;
  const middle = (rho: number) => (zInside(rho) + zOutside(rho)) / 2;
  const slopeOf = (f: (rho: number) => number, rho: number) => {
    const h = Math.max(1e-6, 1e-5 * insideRadius);
    const low = Math.max(0, rho - h);
    const high = Math.min(insideRadius, rho + h);
    return high > low ? (f(high) - f(low)) / (high - low) : 0;
  };
  return {
    anchor: 'head_crown',
    offsetRange: [0, insideRadius],
    defaultOffset: 0,
    frameAt(rho: number, azimuth: number): HostFrame {
      const phi = azimuth * DEG;
      const outside = zOutside(rho);
      return { origin: [rho * Math.cos(phi), rho * Math.sin(phi), outside], axis: [0, 0, 1], wall: outside - zInside(rho) };
    },
    cavity() {
      cached ??= context.kernel.revolve(cavity);
      return cached;
    },
    sideOf(point) {
      const rho = Math.hypot(point[0], point[1]);
      return Math.abs(point[2] - zOutside(rho)) < Math.abs(point[2] - zInside(rho)) ? 'outside' : 'inside';
    },
    normalFrameAt(rho: number, azimuth: number) {
      const slope = slopeOf(zInside, rho);
      const length = Math.hypot(1, slope);
      const [nr, nz] = [-slope / length, 1 / length];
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
      const slope = slopeOf(middle, rho);
      const length = Math.hypot(1, slope);
      return { surface: surfaceAt(rho), thickness, meridian: [1 / length, slope / length] };
    },
  };
}

/** The outside radius of the course a closure meets: stated by the neighbour, or assumed. */
function courseOutside(
  context: RunContext,
  a: number,
  thickness: number,
  notes: Note[]
): number {
  if (context.neighbourOutsideRadius !== undefined) return context.neighbourOutsideRadius;
  notes.push(
    note(
      `No course stands next to it: the course's wall is drawn as ${mm(thickness)}, the part's own`,
      undefined,
      scope('assumed', 'course wall', 'the neighbouring course', mm(thickness))
    )
  );
  return a + thickness;
}

/**
 * The top curb of J 3234.1: stated as an AREA, which is all the rule reads, and drawn as an
 * equal-leg angle `L × L × L/10` of that area — `A = c·(2L − c)`, so `L = sqrt(A / 0.19)` — its
 * vertical leg against the course's outside, its horizontal leg outward at the course's top.
 */
/** The ring a closure may carry at its junction with the course: the symbol stating its area, and how it is named. */
interface Ring {
  readonly symbol: string;
  readonly name: string;
  readonly clause: string;
  readonly closure: string;
}
const TOP_CURB: Ring = { symbol: Sym.TOP_CURB_AREA, name: 'Top curb', clause: 'J 3234.1', closure: 'a roof' };
const BOTTOM_RING: Ring = { symbol: Sym.BOTTOM_RING_AREA, name: 'Bottom reinforcing ring', clause: 'J 3224.2 c) and d)', closure: 'a bottom' };

/**
 * An angle of the stated area against the course's outside face, running along the course from the
 * junction: a roof's top curb (J 3234.1), or a shaped bottom's reinforcing ring, which J 3224.2 c)
 * and d) count in the junction zone. Both codes read the area alone, so the section is assumed.
 */
function junctionRing(ring: Ring, component: ComponentDefinition, context: RunContext, courseOutsideRadius: number, notes: Note[]): Solid | undefined {
  const area = optionalDimension(component, ring.symbol);
  if (area === undefined) return undefined;
  if (context.neighbourOutsideRadius === undefined) {
    notes.push(notBuiltNote(`${ring.name} stated with no course to stand against: not drawn`, ring.symbol, `${area} mm²`, `${ring.closure} with no course beside it`));
    return undefined;
  }
  const leg = Math.sqrt(area / 0.19);
  const c = leg / 10;
  const r = courseOutsideRadius;
  notes.push(
    representedNote(
      `${ring.name} drawn as an equal-leg angle ${mm(leg)} × ${mm(leg)} × ${mm(c)}, the area stated; ${ring.clause} reads the area alone`,
      ring.symbol,
      `${Number(area.toPrecision(5))} mm²`,
      `angle ${mm(leg)} × ${mm(leg)} × ${mm(c)}`
    )
  );
  return context.kernel.revolve({
    start: [r, 0],
    steps: [line(r, -leg), line(r + c, -leg), line(r + c, -c), line(r + leg, -c), line(r + leg, 0)],
  });
}

/**
 * RCC-M J 3235: the flat bottom of a vertical tank, a plate of thickness `t` the first course
 * stands on. It projects `e_b` beyond the course's mid-plane; with `w_a` stated its outer ring is an
 * annular plate of that width, drawn at the same `t` with its seam to the centre plates marked.
 * The foundation carries it, so it spans nothing: J 3235 sizes it by a minimum and a layout, and
 * nothing here is a plate in bending.
 */
export const tankFlatBottom: RunBuilder = (component, context) => {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const a = diameter / 2;
  const notes: Note[] = [];
  const outside = courseOutside(context, a, thickness, notes);
  const midPlane = (a + outside) / 2;

  const projection = optionalDimension(component, Sym.BOTTOM_PROJECTION);
  let rim = outside;
  if (projection === undefined) {
    notes.push(assumedNote('Bottom projection not stated: the plate is drawn flush with the course\'s outside face', Sym.BOTTOM_PROJECTION, mm(outside - midPlane)));
  } else {
    rim = midPlane + projection;
    if (rim < outside - 1e-9) {
      throw new BuildError(
        component,
        `projects ${mm(projection)} beyond the course's mid-plane, which stops under the course's own wall`,
        scope('out_of_scope', Sym.BOTTOM_PROJECTION, `≥ ${mm(outside - midPlane)}, half the course's wall`, mm(projection))
      );
    }
  }

  const width = optionalDimension(component, Sym.ANNULAR_PLATE_WIDTH);
  let seam: number | undefined;
  if (width !== undefined) {
    seam = rim - width;
    if (seam <= 0) {
      throw new BuildError(
        component,
        `has an annular ring ${mm(width)} wide on a bottom ${mm(2 * rim)} across`,
        scope('out_of_scope', Sym.ANNULAR_PLATE_WIDTH, `< ${mm(rim)}, the bottom's radius`, mm(width))
      );
    }
    if (seam >= a) {
      throw new BuildError(
        component,
        `has an annular ring ${mm(width)} wide that stops outside the course's bore, so the course stands across its seam`,
        scope('out_of_scope', Sym.ANNULAR_PLATE_WIDTH, `> ${mm(rim - a)}, from the rim to inside the course`, mm(width))
      );
    }
  }

  // One plate, its upper face split at the annular seam so the seam is an edge of the drawing.
  const across = (z: number, outward: boolean): ProfileStep[] => {
    const stops = seam === undefined ? [] : [seam];
    return outward ? [...stops.map((r) => line(r, z)), line(rim, z)] : [...stops.reverse().map((r) => line(r, z)), line(0, z)];
  };
  const landmarks: Landmark[] = [
    ...seatLandmarks(0, diameter, 2 * outside, 'Course seat'),
    { key: 'rim-upper', z: 0, diameter: 2 * rim, role: 'Bottom rim (upper face)' },
    { key: 'rim-lower', z: thickness, diameter: 2 * rim, role: 'Bottom rim (underside)' },
  ];
  if (seam !== undefined) {
    landmarks.push(
      { key: 'annular-seam-upper', z: 0, diameter: 2 * seam, role: 'Annular ring seam (upper face)' },
      { key: 'annular-seam-lower', z: thickness, diameter: 2 * seam, role: 'Annular ring seam (underside)' }
    );
    notes.push(
      representedNote(
        'The annular ring is drawn at the bottom\'s own thickness; a thicker ring is the engine\'s to state',
        Sym.ANNULAR_PLATE_WIDTH,
        'annular ring',
        `${mm(width!)} wide at ${mm(thickness)}`
      )
    );
  }

  return {
    solid: context.kernel.revolve({ start: [0, 0], steps: [...across(0, true), line(rim, thickness), ...across(thickness, false)] }),
    height: thickness,
    // The course sits on the plate: its annulus is the junction, the overhang a landmark.
    lower: { insideDiameter: diameter, outsideDiameter: 2 * outside, wall: { surface: PLANE, thickness, meridian: [1, 0] } },
    upper: null,
    landmarks,
    host: closureHost(
      context,
      a,
      thickness,
      () => 0,
      () => thickness,
      { start: [0, -a / 4], steps: [line(a, -a / 4), line(a, 0), line(0, 0)] },
      () => PLANE
    ),
    // The plate's mid-plane, from under the course's mid-plane to the axis.
    meridian: [
      [midPlane, thickness / 2],
      [0, thickness / 2],
    ],
    notes,
  };
};

/**
 * RCC-M J 3233.3: a self-supporting conical roof on the top of the last course, its plate `t`
 * thick and its slope `θ` from the HORIZONTAL. The inside surface runs from the course's bore to
 * the apex, rising `D/2 · tan θ`; the outside is its offset `t` along the normal, cut square where
 * it passes the course's outside face.
 */
export const tankConicalRoof: RunBuilder = (component, context) =>
  conicalClosure(component, context, { slope: Sym.ROOF_SLOPE_ANGLE, what: 'roof', seat: 'Roof seat', ring: TOP_CURB });

/**
 * RCC-M J 3252.2: a conical tank bottom, apex down, butt welded to the first course — the conical
 * roof's geometry with the bottom's own slope `θ_b` from the horizontal and, in place of the curb, a reinforcing ring stated by its area (J 3224.2 c and d). Drawn crown up
 * in its own frame like the roof; the assembly turns it over when it closes the bottom of the run.
 * Its junction is the course's annulus, the cone's end cut square at the course's outside face —
 * the full penetration butt weld's two faces.
 */
export const tankConicalBottom: RunBuilder = (component, context) =>
  conicalClosure(component, context, { slope: Sym.BOTTOM_SLOPE_ANGLE, what: 'bottom', seat: 'Bottom seat', ring: BOTTOM_RING });

function conicalClosure(
  component: ComponentDefinition,
  context: RunContext,
  as: { slope: string; what: string; seat: string; ring: Ring }
): ReturnType<RunBuilder> {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const slope = requireDimension(component, as.slope);
  if (!(slope > 0 && slope < 90)) {
    throw new BuildError(
      component,
      `has a ${as.what} slope of ${slope}° from the horizontal, a cone needs more than 0° and less than 90°`,
      scope('out_of_scope', as.slope, '0° < θ < 90°', `${slope}°`)
    );
  }
  const a = diameter / 2;
  const notes: Note[] = [];
  const outside = courseOutside(context, a, thickness, notes);
  const [sin, cos, tan] = [Math.sin(slope * DEG), Math.cos(slope * DEG), Math.tan(slope * DEG)];
  const rise = a * tan;
  const lift = thickness / cos;
  const zInside = (rho: number) => (a - Math.min(rho, a)) * tan;
  const zOutside = (rho: number) => zInside(rho) + lift;
  // Where the outside surface reaches the course's end, and where it is cut off by its outside face.
  const reach = a + thickness / sin;
  const edge = Math.min(reach, outside);
  const curb = junctionRing(as.ring, component, context, outside, notes);
  const surfaceAt = (rho: number): WallSurface => ({ kind: 'cone', principalRadii: [null, (rho + (thickness / 2) * sin) / sin] });

  return {
    solid: context.kernel.revolve({
      start: [a, 0],
      steps: [line(edge, 0), ...(edge < reach ? [line(edge, (a - edge) * tan + lift)] : []), line(0, rise + lift), line(0, rise)],
    }),
    ...(curb ? { extraSolids: [curb] } : {}),
    height: rise + lift,
    lower: {
      insideDiameter: diameter,
      outsideDiameter: 2 * outside,
      wall: { surface: surfaceAt(a), thickness, meridian: [cos, -sin] },
    },
    upper: null,
    landmarks: [
      ...seatLandmarks(0, diameter, 2 * outside, as.seat),
      { key: 'apex', z: rise, diameter: 0, role: 'Apex (inside)' },
    ],
    host: closureHost(
      context,
      a,
      thickness,
      zInside,
      zOutside,
      { start: [0, -a / 4], steps: [line(a, -a / 4), line(a, 0), line(0, rise)] },
      surfaceAt
    ),
    // The mid-surface, from where it crosses the course's top to the apex.
    meridian: [
      [a + thickness / (2 * sin), 0],
      [0, rise + lift / 2],
    ],
    notes,
  };
}

/**
 * RCC-M J 3233.4: a self-supporting dome roof, a spherical cap of crown radius `R_s` with no
 * knuckle, meeting the course's bore at the course's top. It rises `R_s − sqrt(R_s² − (D/2)²)`;
 * the outside is the concentric sphere `R_s + t`, cut square at the course's outside face.
 */
export const tankDomeRoof: RunBuilder = (component, context) =>
  sphericalClosure(component, context, { seat: 'Roof seat', ring: TOP_CURB });

/**
 * RCC-M J 3252.2: a dished tank bottom, a spherical cap of crown radius `R` with no knuckle, convex
 * down, butt welded to the first course — the dome roof's geometry with a reinforcing ring in place of its curb, turned over
 * by the assembly when it closes the bottom of the run.
 */
export const tankDishedBottom: RunBuilder = (component, context) =>
  sphericalClosure(component, context, { seat: 'Bottom seat', ring: BOTTOM_RING });

function sphericalClosure(
  component: ComponentDefinition,
  context: RunContext,
  as: { seat: string; ring: Ring }
): ReturnType<RunBuilder> {
  const diameter = requireDimension(component, Sym.INSIDE_DIAMETER);
  const thickness = requireDimension(component, Sym.THICKNESS);
  const crown = requireDimension(component, Sym.CROWN_RADIUS);
  const a = diameter / 2;
  if (crown < a) {
    throw new BuildError(
      component,
      `has a crown radius of ${mm(crown)}, smaller than the ${mm(a)} radius it has to span`,
      scope('out_of_scope', Sym.CROWN_RADIUS, `≥ ${mm(a)}, D/2`, mm(crown))
    );
  }
  const notes: Note[] = [];
  const outside = courseOutside(context, a, thickness, notes);
  // The sphere's centre, below the course's top.
  const zc = -Math.sqrt(crown * crown - a * a);
  const rise = crown + zc;
  const big = crown + thickness;
  const zInside = (rho: number) => zc + Math.sqrt(crown * crown - Math.min(rho, a) ** 2);
  const zOutside = (rho: number) => zc + Math.sqrt(big * big - Math.min(rho, a) ** 2);
  const reach = Math.sqrt(big * big - zc * zc);
  const edge = Math.min(reach, outside);
  const zEdge = zc + Math.sqrt(big * big - edge * edge);
  const curb = junctionRing(as.ring, component, context, outside, notes);
  const at = (radius: number, angle: number): Point2 => [radius * Math.cos(angle), zc + radius * Math.sin(angle)];
  const outsideFrom = Math.asin((zEdge - zc) / big);
  const insideFrom = Math.asin(-zc / crown);
  const mean = crown + thickness / 2;
  const meanFrom = Math.asin(-zc / mean);
  const surface = sphereSurface(mean);
  const toward = Math.atan2(-zc, a);

  return {
    solid: context.kernel.revolve({
      start: [a, 0],
      steps: [
        line(edge, 0),
        ...(zEdge > 1e-9 ? [line(edge, zEdge)] : []),
        arc([0, zc + big], at(big, (outsideFrom + Math.PI / 2) / 2)),
        line(0, rise),
        arc([a, 0], at(crown, (insideFrom + Math.PI / 2) / 2)),
      ],
    }),
    ...(curb ? { extraSolids: [curb] } : {}),
    height: big + zc,
    lower: {
      insideDiameter: diameter,
      outsideDiameter: 2 * outside,
      // Away from the roof along its meridian: down and outward, square to the radius at the seat.
      wall: { surface, thickness, meridian: [Math.sin(toward), -Math.cos(toward)] },
    },
    upper: null,
    landmarks: [...seatLandmarks(0, diameter, 2 * outside, as.seat), { key: 'crown', z: rise, diameter: 0, role: 'Crown (inside)' }],
    host: closureHost(
      context,
      a,
      thickness,
      zInside,
      zOutside,
      { start: [0, -a / 4], steps: [line(a, -a / 4), line(a, 0), arc([0, rise], at(crown, (insideFrom + Math.PI / 2) / 2))] },
      () => surface
    ),
    meridian: Array.from({ length: 33 }, (_, i): Point2 => at(mean, meanFrom + ((Math.PI / 2 - meanFrom) * i) / 32)),
    notes,
  };
}

export const TANK_BUILDERS: Readonly<Record<string, RunBuilder>> = {
  tank_flat_bottom: tankFlatBottom,
  tank_conical_roof: tankConicalRoof,
  tank_dome_roof: tankDomeRoof,
  tank_conical_bottom: tankConicalBottom,
  tank_dished_bottom: tankDishedBottom,
};
