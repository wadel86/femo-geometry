// Where an opening's hole meets the mean surface of the wall it is cut in. Two sheets read this: the
// shell development unrolls the line, and the head details project it onto the head's plan. Either
// way, the line is what a fabricator marks out.
import type { Vec3 } from '../kernel/GeometryKernel.ts';
import { cross, unit, type Placed } from './sheet.ts';

/** Points round each hole's outline. */
export const OUTLINE_POINTS = 120;

/**
 * A wall's mean surface, as a surface of revolution about the vessel axis. It is given by its radius
 * at each height along the axis, in the assembly's frame.
 */
export type MeanSurface = (z: number) => number;

/**
 * An opening's hole on a mean surface: where its axis meets the surface, and its outline there, in
 * the assembly's frame.
 *
 * Each generator of the bore, at one angle round its axis, is followed in from outside until it
 * first meets the surface. The bore may be a cone, as a leaning boss's is. Returns null if some
 * generator never meets the surface, which happens to a hole that runs off its wall.
 */
export function holeOnSurface(placed: Placed, surface: MeanSurface, wall: number): { centre: Vec3; outline: Vec3[] } | null {
  const a = placed.axis;
  const o = placed.origin;
  const { radius, taper, insideRadius, depth } = placed.opening;
  const across1 = unit(Math.abs(a[2]) < 0.9 ? cross(a, [0, 0, 1]) : cross(a, [1, 0, 0]));
  const across2 = cross(a, across1);
  // The bore's radius at s along the axis, s < 0 going inward. With a taper it grows as it goes in.
  // With an inside radius but no taper, the bore changes between the two surfaces, so its mean is
  // used.
  const bore = (s: number) =>
    taper !== undefined ? radius - taper * s : insideRadius !== undefined ? (radius + insideRadius) / 2 : radius;
  const reach = depth + wall + radius;
  const meet = (point: (s: number) => Vec3): Vec3 | null => {
    const f = (s: number) => {
      const p = point(s);
      return Math.hypot(p[0], p[1]) - surface(p[2]);
    };
    const n = 400;
    let prev = reach;
    let fPrev = f(prev);
    for (let i = 1; i <= n; i++) {
      const s = reach - (2 * reach * i) / n;
      const fs = f(s);
      if (fPrev > 0 && fs <= 0) {
        let [hi, lo] = [prev, s];
        for (let k = 0; k < 60; k++) {
          const mid = (hi + lo) / 2;
          if (f(mid) > 0) hi = mid;
          else lo = mid;
        }
        return point((hi + lo) / 2);
      }
      prev = s;
      fPrev = fs;
    }
    return null;
  };
  const centre = meet((s) => [o[0] + s * a[0], o[1] + s * a[1], o[2] + s * a[2]]);
  if (!centre) return null;
  const outline: Vec3[] = [];
  for (let i = 0; i < OUTLINE_POINTS; i++) {
    const phi = (2 * Math.PI * i) / OUTLINE_POINTS;
    const p = meet((s) => {
      const r = bore(s);
      const c = Math.cos(phi) * r;
      const k = Math.sin(phi) * r;
      return [
        o[0] + s * a[0] + c * across1[0] + k * across2[0],
        o[1] + s * a[1] + c * across1[1] + k * across2[1],
        o[2] + s * a[2] + c * across1[2] + k * across2[2],
      ];
    });
    if (!p) return null;
    outline.push(p);
  }
  return { centre, outline };
}
