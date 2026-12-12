// The holes a tubesheet is drilled with: its own pattern, less the centres its bundle leaves out
// for the pass lanes. The plate states the pattern and the bundle states the lanes, so neither
// part alone knows where the holes go; this is where the two are read together, once, for every
// reader that needs the answer — the plate's mass and fluid space, and the tubesheet layout sheet.
import { tubePattern } from '../builders/exchangers.ts';
import type { Point2, Vec3 } from '../kernel/GeometryKernel.ts';
import { toAssembly, toAssemblyVector, type BuiltPart } from './buildAssembly.ts';

/** Two centres closer than this are the same hole. */
export const SAME_HOLE = 0.05;

/** A pass lane on the face of a plate, in the assembly's frame. */
export interface Lane {
  readonly width: number;
  /** Unit, along the lane. */
  readonly direction: Point2;
  /** A point on the lane's centre line. */
  readonly through: Point2;
}

/** The plate's drilling, as its pattern and its bundle's lanes give it. */
export interface DrilledHoles {
  /** The centres to drill, in the assembly's frame, across the axis. */
  readonly holes: readonly Point2[];
  /** The plate's pattern, before the lanes are cleared, in the same frame. */
  readonly pattern: readonly Point2[];
  readonly lanes: readonly Lane[];
  /** The bundle drilled for: the one on the plate's pattern, if the vessel has one. */
  readonly bundle?: BuiltPart;
}

/** What a plate's idealisation carries of its pattern: enough to lay it out again. */
export interface PlatePattern {
  readonly pitch: number;
  readonly layoutAngle: number;
  readonly limitRadius: number;
  readonly tubeOutsideDiameter: number;
}

/** The pattern an `equivalent_solid_plate` idealisation carries, or none if it does not carry one. */
export function platePatternOf(part: Pick<BuiltPart, 'idealisations'>): PlatePattern | undefined {
  const plate = part.idealisations?.find((i) => i.kind === 'equivalent_solid_plate');
  if (!plate) return undefined;
  const data = plate.data as Record<string, unknown>;
  const pattern = {
    pitch: Number(data.pitch),
    layoutAngle: Number(data.layoutAngle),
    limitRadius: Number(data.limitRadius),
    tubeOutsideDiameter: Number(data.tubeOutsideDiameter),
  };
  return Object.values(pattern).every(Number.isFinite) ? pattern : undefined;
}

/**
 * The holes of a plate drawn as an equivalent solid plate: every centre of its pattern a tube of
 * the bundle on the same pattern goes through. A bundle is matched by its pattern — pitch, layout
 * angle and outer tube limit — since nothing joins a bundle to its plates but the tubes. With no
 * such bundle the whole pattern is drilled, no lane being known.
 */
export function drilledHoles(part: BuiltPart, bundles: readonly BuiltPart[]): DrilledHoles | undefined {
  const own = platePatternOf(part);
  if (!own) return undefined;
  const { pitch, layoutAngle, limitRadius, tubeOutsideDiameter } = own;
  const pattern = tubePattern(pitch, limitRadius, layoutAngle).map((c) => flat(toAssembly([c[0], c[1], 0], part.transform)));
  const bundle = bundles.find(
    (b) =>
      b.bundle !== undefined &&
      Math.abs(b.bundle.pitch - pitch) < SAME_HOLE &&
      Math.abs(b.bundle.layoutAngle - layoutAngle) < 0.5 &&
      Math.abs(b.bundle.limitRadius - limitRadius) < SAME_HOLE
  );
  const lanes: Lane[] = [];
  if (bundle?.bundle?.lanes) {
    const { width, azimuths, offsets } = bundle.bundle.lanes;
    azimuths.forEach((a, k) => {
      const rad = (a * Math.PI) / 180;
      const along = toAssemblyVector([Math.cos(rad), Math.sin(rad), 0], bundle.transform);
      const offset = offsets?.[k] ?? 0;
      const on = toAssembly([-offset * Math.sin(rad), offset * Math.cos(rad), 0], bundle.transform);
      const length = Math.hypot(along[0], along[1]);
      lanes.push({ width, direction: [along[0] / length, along[1] / length], through: [on[0], on[1]] });
    });
  }
  const holes = clear(pattern, lanes, tubeOutsideDiameter);
  return { holes, pattern, lanes, ...(bundle ? { bundle } : {}) };
}

/** The centres of a pattern no tube of `tube` diameter would stand in a lane from. */
export function clear(centres: readonly Point2[], lanes: readonly Lane[], tube: number): Point2[] {
  return centres.filter((c) => lanes.every((lane) => acrossLane(c, lane) >= (lane.width + tube) / 2 - 1e-9));
}

/** A centre's distance from a lane's centre line. */
function acrossLane(c: Point2, lane: Lane): number {
  return Math.abs((c[0] - lane.through[0]) * -lane.direction[1] + (c[1] - lane.through[1]) * lane.direction[0]);
}

function flat(p: Vec3): Point2 {
  return [p[0], p[1]];
}
