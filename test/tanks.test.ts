// RCC-M Volume J's vertical storage tank: a flat bottom the first course stands on, and a conical
// or dome roof on the last. Generic dimensions — a 10 m tank of 2 m courses, 10, 8 and 6 mm.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssemblyBuilder, solidToAssembly } from '../src/assembly/buildAssembly.ts';
import { resolveGeometry } from '../src/assembly/resolve.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../src/definition.ts';
import { kernel, part } from './fixtures.ts';

const close = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected} ± ${tolerance}`);

const D = 10000;
const a = D / 2;
const BOTTOM = { inside_diameter: D, thickness: 8, bottom_projection: 80, annular_plate_width: 600 };
const CONE = { inside_diameter: D, thickness: 6, roof_slope_angle: 20 };
const DOME = { inside_diameter: D, thickness: 6, crown_radius: 10000 };

const tank = (bottom: Record<string, number> | null, roof: ComponentDefinition | null): AssemblyDefinition => ({
  components: [
    ...(bottom ? [part('B', 'tank_flat_bottom', bottom, 0)] : []),
    ...[10, 8, 6].map((t, i) => part(`S${i + 1}`, 'cylindrical_shell', { inside_diameter: D, thickness: t, course_length: 2000 }, i + 1)),
    ...(roof ? [roof] : []),
  ],
  placements: {},
  reversed: [],
});
const build = (definition: AssemblyDefinition) => new AssemblyBuilder(kernel).build(definition);
const partOf = (definition: AssemblyDefinition, id: string) => build(definition).parts.find((p) => p.componentId === id)!;
const boundsOf = (p: ReturnType<typeof partOf>, index = 0) => kernel.bounds(solidToAssembly(kernel, p.solids[index]!, p.transform));

test('the flat bottom lies under the first course, projecting e_b past its mid-plane, its annular seam an edge', () => {
  const definition = tank(BOTTOM, part('R', 'tank_conical_roof', CONE, 4));
  const model = build(definition);
  const bottom = model.parts.find((p) => p.componentId === 'B')!;
  assert.equal(bottom.status, 'drawn', bottom.message);
  assert.ok(kernel.isValid(bottom.solids[0]!));
  const rim = a + 10 / 2 + 80;
  // Under the course: the plate from z = 0 down to −t... and the first course on its upper face.
  const box = boundsOf(bottom);
  close(box.max[2]! - box.min[2]!, 8);
  close(box.max[0]!, rim, 1e-6);
  const course = boundsOf(model.parts.find((p) => p.componentId === 'S1')!);
  close(course.min[2]!, box.max[2]!);
  // One plate, its volume the disc.
  close(kernel.volume(bottom.solids[0]!), Math.PI * rim * rim * 8, 1e-6 * Math.PI * rim * rim * 8);
  // The seam: a circle of radius rim − w_a on both faces, as edges of the drawing.
  const seam = rim - 600;
  const keys = bottom.landmarks!.map((l) => l.key);
  assert.ok(keys.includes('annular-seam-upper') && keys.includes('annular-seam-lower'));
  const circles = kernel
    .tessellate(bottom.solids[0]!, 1)
    .edges.filter((e) => e.closed && Math.abs(Math.hypot(e.start[0], e.start[1]) - seam) < 1e-3);
  assert.equal(circles.length, 2, 'the annular seam is an edge on each face');
  // The course sits on the plate: a joint with nothing wrong with it.
  const joints = resolveGeometry(definition, model, kernel).joints;
  const joint = joints.find((j) => j.id === 'B:lower~S1:lower');
  assert.ok(joint, joints.map((j) => j.id).join(', '));
  assert.deepEqual(joint.issues, []);
});

test('an unstated projection is drawn flush with the course; one short of its wall, or a ring that stops outside the bore, is refused', () => {
  const flush = partOf(tank({ inside_diameter: D, thickness: 8 }, null), 'B');
  assert.equal(flush.status, 'drawn', flush.message);
  close(boundsOf(flush).max[0]!, a + 10, 1e-6);
  assert.deepEqual(flush.notes.map((n) => n.symbol), ['bottom_projection']);

  const refused = (dimensions: Record<string, number>) => partOf(tank({ ...BOTTOM, ...dimensions }, null), 'B').scope?.parameter;
  assert.equal(refused({ bottom_projection: 4 }), 'bottom_projection');
  assert.equal(refused({ annular_plate_width: 50 }), 'annular_plate_width');
  assert.equal(refused({ annular_plate_width: 6000 }), 'annular_plate_width');
});

test('the conical roof sits on the last course and rises D/2·tan θ inside; its curb is an angle of the stated area', () => {
  const definition = tank(BOTTOM, part('R', 'tank_conical_roof', { ...CONE, top_curb_area: 1500 }, 4));
  const model = build(definition);
  const roof = model.parts.find((p) => p.componentId === 'R')!;
  assert.equal(roof.status, 'drawn', roof.message);
  for (const solid of roof.solids) assert.ok(kernel.isValid(solid));
  const top = boundsOf(model.parts.find((p) => p.componentId === 'S3')!).max[2]!;
  const theta = (20 * Math.PI) / 180;
  const box = boundsOf(roof);
  close(box.min[2]!, top);
  close(box.max[2]! - top, a * Math.tan(theta) + 6 / Math.cos(theta), 1e-6);
  // Cut square at the course's outside face, a 6 mm plate at 20° reaching past it.
  close(box.max[0]!, a + 6, 1e-6);
  // The curb: A = c(2L − c) at c = L/10, against the course's top.
  assert.equal(roof.solids.length, 2);
  close(kernel.volume(roof.solids[1]!), 2 * Math.PI * 1500 * (a + 6 + centroidOffset(1500)), 1e-3 * 2 * Math.PI * 1500 * a);
  assert.ok(roof.notes.some((n) => n.scope?.reason === 'represented' && n.scope?.parameter === 'top_curb_area'));
  const joint = resolveGeometry(definition, model, kernel).joints.find((j) => j.id === 'S3:upper~R:lower');
  assert.ok(joint);
  assert.deepEqual(joint.issues, []);

  // The specimen's own volume: the wall t along the normal, swept over the slant from bore to apex,
  // less what the square cut takes off the outside corner.
  const bare = partOf(tank(null, part('R', 'tank_conical_roof', CONE, 4)), 'R');
  const slant = a / Math.cos(theta);
  const swept = Math.PI * (a + 6 / (2 * Math.sin(theta))) * slant * 6;
  close(kernel.volume(bare.solids[0]!), swept, 2e-3 * swept);
});

/** The radial distance of an equal-leg angle's centroid from its heel, L = sqrt(A/0.19), c = L/10. */
function centroidOffset(area: number): number {
  const L = Math.sqrt(area / 0.19);
  const c = L / 10;
  // Vertical leg c × L at x = c/2, horizontal leg (L − c) × c at x = c + (L − c)/2.
  return (c * L * (c / 2) + (L - c) * c * (c + (L - c) / 2)) / area;
}

test('the dome roof is a cap of R_s with no knuckle, rising R_s − sqrt(R_s² − (D/2)²)', () => {
  const definition = tank(BOTTOM, part('R', 'tank_dome_roof', DOME, 4));
  const model = build(definition);
  const roof = model.parts.find((p) => p.componentId === 'R')!;
  assert.equal(roof.status, 'drawn', roof.message);
  assert.ok(kernel.isValid(roof.solids[0]!));
  const top = boundsOf(model.parts.find((p) => p.componentId === 'S3')!).max[2]!;
  const rise = 10000 - Math.sqrt(10000 ** 2 - a * a);
  const box = boundsOf(roof);
  close(box.min[2]!, top);
  close(box.max[2]! - top, rise + 6, 1e-6);
  assert.deepEqual(roof.notes, []);
  // The cap's volume: the shell between R_s and R_s + t above the seat, less the square cut.
  const zc = -Math.sqrt(10000 ** 2 - a * a);
  const cap = (R: number) => (Math.PI / 3) * (R + zc) ** 2 * (3 * R - (R + zc));
  const shell = cap(10006) - cap(10000);
  close(kernel.volume(roof.solids[0]!), shell, 2e-3 * shell);
  const joint = resolveGeometry(definition, model, kernel).joints.find((j) => j.id === 'S3:upper~R:lower');
  assert.ok(joint);
  assert.deepEqual(joint.issues, []);

  assert.equal(partOf(tank(null, part('R', 'tank_dome_roof', { ...DOME, crown_radius: 4000 }, 4)), 'R').scope?.parameter, 'crown_radius');
  assert.equal(partOf(tank(null, part('R', 'tank_conical_roof', { ...CONE, roof_slope_angle: 90 }, 4)), 'R').scope?.parameter, 'roof_slope_angle');
});

// J 3252.2's other bottoms, butt welded under the first course: a cone apex down and a dished cap
// convex down. Both hang from the course, so they lie wholly below its bottom end.
const shaped = (kind: string, dimensions: Record<string, number>): AssemblyDefinition => {
  const rest = tank(null, part('R', 'tank_conical_roof', CONE, 4));
  return { ...rest, components: [part('B', kind, dimensions, 0), ...rest.components] };
};

test('a conical bottom hangs apex down from the first course, falling D/2·tan θ_b inside, its joint a butt weld', () => {
  const definition = shaped('tank_conical_bottom', { inside_diameter: D, thickness: 10, bottom_slope_angle: 15 });
  const model = build(definition);
  const bottom = model.parts.find((p) => p.componentId === 'B')!;
  assert.equal(bottom.status, 'drawn', bottom.message);
  assert.ok(kernel.isValid(bottom.solids[0]!));
  const foot = boundsOf(model.parts.find((p) => p.componentId === 'S1')!).min[2]!;
  const theta = (15 * Math.PI) / 180;
  const box = boundsOf(bottom);
  // Turned over: its seat at the course's foot, its apex below by the inside fall plus the wall.
  close(box.max[2]!, foot);
  close(foot - box.min[2]!, a * Math.tan(theta) + 10 / Math.cos(theta), 1e-6);
  // No curb on a bottom, and its end cut square at the course's outside face.
  assert.equal(bottom.solids.length, 1);
  close(box.max[0]!, a + 10, 1e-6);
  assert.deepEqual(bottom.notes, []);
  const joint = resolveGeometry(definition, model, kernel).joints.find((j) => j.id === 'B:lower~S1:lower');
  assert.ok(joint);
  assert.equal(joint.kind, 'butt_weld');
  assert.deepEqual(joint.issues, []);
  assert.equal(partOf(shaped('tank_conical_bottom', { inside_diameter: D, thickness: 10, bottom_slope_angle: 0 }), 'B').scope?.parameter, 'bottom_slope_angle');
});

test("a shaped bottom's reinforcing ring is an angle of the stated area on the first course, above the joint", () => {
  for (const [kind, shape] of [
    ['tank_conical_bottom', { bottom_slope_angle: 15 }],
    ['tank_dished_bottom', { crown_radius: 10000 }],
  ] as const) {
    const model = build(shaped(kind, { inside_diameter: D, thickness: 10, ...shape, bottom_ring_area: 1500 }));
    const bottom = model.parts.find((p) => p.componentId === 'B')!;
    assert.equal(bottom.status, 'drawn', bottom.message);
    assert.equal(bottom.solids.length, 2, kind);
    const ring = boundsOf(bottom, 1);
    const foot = boundsOf(model.parts.find((p) => p.componentId === 'S1')!).min[2]!;
    // Turned over with the bottom: it runs up the course from the joint, outside it.
    close(ring.min[2]!, foot, 1e-6);
    close(ring.max[2]! - foot, Math.sqrt(1500 / 0.19), 1e-6);
    close(ring.min[0]!, -(a + 10 + Math.sqrt(1500 / 0.19)), 1e-6);
    close(kernel.volume(bottom.solids[1]!), 2 * Math.PI * 1500 * (a + 10 + centroidOffset(1500)), 1e-3 * 2 * Math.PI * 1500 * a);
    assert.ok(bottom.notes.some((n) => n.scope?.reason === 'represented' && n.scope?.parameter === 'bottom_ring_area'));
  }
});

test('a dished bottom is a cap of R hanging convex down, falling R − sqrt(R² − (D/2)²) inside', () => {
  const R = 10000;
  const definition = shaped('tank_dished_bottom', { inside_diameter: D, thickness: 10, crown_radius: R });
  const model = build(definition);
  const bottom = model.parts.find((p) => p.componentId === 'B')!;
  assert.equal(bottom.status, 'drawn', bottom.message);
  assert.ok(kernel.isValid(bottom.solids[0]!));
  const foot = boundsOf(model.parts.find((p) => p.componentId === 'S1')!).min[2]!;
  const box = boundsOf(bottom);
  close(box.max[2]!, foot);
  close(foot - box.min[2]!, R - Math.sqrt(R * R - a * a) + 10, 1e-6);
  assert.equal(bottom.solids.length, 1);
  const joint = resolveGeometry(definition, model, kernel).joints.find((j) => j.id === 'B:lower~S1:lower');
  assert.ok(joint);
  assert.deepEqual(joint.issues, []);
  assert.equal(partOf(shaped('tank_dished_bottom', { inside_diameter: D, thickness: 10, crown_radius: 4000 }), 'B').scope?.parameter, 'crown_radius');
});

test('a drain stands in a shaped bottom, at the apex or off the axis', () => {
  const definition = shaped('tank_conical_bottom', { inside_diameter: D, thickness: 10, bottom_slope_angle: 15 });
  const drain = { nozzle_inside_diameter: 100, nozzle_thickness: 8, nozzle_outward_projection: 200 };
  const withDrains: AssemblyDefinition = {
    ...definition,
    components: [...definition.components, part('N1', 'radial_nozzle', drain, 0, 'B'), part('N2', 'radial_nozzle', drain, 0, 'B')],
    placements: { N1: { anchor: 'head_crown', axialOffset: 0, azimuth: 0 }, N2: { anchor: 'head_normal', axialOffset: 2000, azimuth: 90 } },
  };
  const model = build(withDrains);
  for (const id of ['N1', 'N2']) {
    const p = model.parts.find((q) => q.componentId === id)!;
    assert.equal(p.status, 'drawn', `${id}: ${p.message}`);
  }
  // Below the course's foot: a bottom's nozzles point down, out of the tank.
  const foot = boundsOf(model.parts.find((p) => p.componentId === 'S1')!).min[2]!;
  assert.ok(boundsOf(model.parts.find((p) => p.componentId === 'N1')!).max[2]! < foot);
});
