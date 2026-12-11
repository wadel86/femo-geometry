import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssemblyBuilder, toAssembly } from '../src/assembly/buildAssembly.ts';
import { resolveGeometry } from '../src/assembly/resolve.ts';
import type { AssemblyDefinition } from '../src/definition.ts';
import { kernel, part, shellSide } from './fixtures.ts';

function resolve(definition: AssemblyDefinition, mode: 'display' | 'analysis' = 'display') {
  const model = new AssemblyBuilder(kernel).build(definition);
  for (const p of model.parts) assert.notEqual(p.status, 'failed', `${p.name}: ${p.message}`);
  return { model, resolved: resolveGeometry(definition, model, kernel, { mode }) };
}

const close = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected} ± ${tolerance}`);

const nozzle = (id: string) =>
  part(id, 'radial_nozzle', { nozzle_inside_diameter: 200, nozzle_thickness: 15, nozzle_outward_projection: 300 }, 0, 'S');

test('two adjacent nozzles: their clear spacing is measured between the necks, and their zones overlap', () => {
  const { resolved } = resolve({
    components: [
      part('S', 'cylindrical_shell', { inside_diameter: 1000, thickness: 20, course_length: 1500 }),
      nozzle('N1'),
      nozzle('N2'),
    ],
    placements: { N1: shellSide(750, 0), N2: shellSide(750, 40) },
    reversed: [],
    layoutRevision: 7,
  });

  // Round the outside surface: the chord between the centres less each neck's outside radius.
  const chord = 2 * 520 * Math.sin((20 * Math.PI) / 180);
  const spacing = resolved.measured.N1.nozzle_spacing;
  close(spacing.value, chord - 2 * 115, 0.01);
  assert.equal(spacing.fillable, true);
  assert.equal(spacing.layoutRevision, 7);
  close(resolved.measured.N2.nozzle_spacing.value, spacing.value, 1e-9);

  const pair = resolved.proximities.find((p) => p.between.includes('S:opening:N1') && p.between.includes('S:opening:N2'))!;
  close(pair.distance, (520 * 40 * Math.PI) / 180 - 2 * 115, 0.01);
  assert.equal(pair.overlap, true, `${pair.distance} against 2.5·√(510·20)`);

  // A course butted to an equal one is a seam, not a discontinuity; the courses' ends are not either.
  assert.deepEqual(
    resolved.discontinuities.map((d) => d.kind),
    ['opening', 'opening']
  );
  const opening = resolved.discontinuities[0];
  close(opening.sqrtRt.below, Math.sqrt(510 * 20), 1e-9);
  close(opening.meridional[1] - opening.meridional[0], 230, 1e-6);
});

test('a stated spacing the layout contradicts is an issue, and a refusal under analysis', () => {
  const definition: AssemblyDefinition = {
    components: [
      part('S', 'cylindrical_shell', { inside_diameter: 1000, thickness: 20, course_length: 1500 }),
      { ...nozzle('N1'), dimensions: { ...nozzle('N1').dimensions, nozzle_spacing: 400 } },
      nozzle('N2'),
    ],
    placements: { N1: shellSide(750, 0), N2: shellSide(750, 40) },
    reversed: [],
  };
  const display = resolve(definition).resolved;
  assert.equal(display.issues.length, 1);
  assert.match(display.issues[0].message, /N1: nozzle_spacing is stated as 400 mm but the layout measures 125\.\d+ mm/);
  // Reported, never resolved: the stated value is left as it is.
  assert.equal(definition.components[1].dimensions.nozzle_spacing, 400);

  const analysis = resolve(definition, 'analysis').resolved;
  assert.ok(analysis.refusals.some((r) => r.symbol === 'nozzle_spacing'));
  assert.equal(analysis.ready, false);
});

test('a saddle near a head: a is measured to the tangent line, past the straight flange', () => {
  const head = { inside_diameter: 2000, head_height: 500, thickness: 16, straight_flange_length: 50 };
  const saddle = { saddle_angle: 120, saddle_width: 250, saddle_distance: 600 };
  const { resolved, model } = resolve({
    components: [
      part('H1', 'ellipsoidal_head', head, 0),
      part('S', 'cylindrical_shell', { inside_diameter: 2000, thickness: 16, course_length: 6000 }, 1),
      part('H2', 'ellipsoidal_head', head, 2),
      part('SA1', 'saddle_support', saddle, 0, 'S'),
      part('SA2', 'saddle_support', saddle, 0, 'S'),
    ],
    placements: { SA2: shellSide(6000 - 700, 0) },
    reversed: [],
  });

  // Unplaced, SA1 is drawn a = 600 from the tangent line: 550 along its course.
  assert.equal(model.parts.find((p) => p.componentId === 'SA1')!.placement?.axialOffset, 550);
  close(resolved.measured.SA1.saddle_distance.value, 600, 1e-6);
  // SA2 was placed 700 from the course's end, which is 750 from the tangent line.
  close(resolved.measured.SA2.saddle_distance.value, 750, 1e-6);
  assert.deepEqual(resolved.issues.map((i) => [i.componentId, i.symbol]), [['SA2', 'saddle_distance']]);

  // The tangent line is a discontinuity of its own, 50 up the flange from the head-to-shell weld.
  const kinds = resolved.discontinuities.map((d) => d.kind);
  assert.equal(kinds.filter((k) => k === 'tangent_line').length, 2);
  const tangent = resolved.discontinuities.find((d) => d.id === 'H1:tangent-line')!;
  const weld = resolved.discontinuities.find((d) => d.kind === 'junction' && d.componentIds.includes('H1'));
  // Ellipsoid to cylinder at the flange end is not a discontinuity at all: the flange is a cylinder.
  assert.equal(weld, undefined);
  const saddleZone = resolved.discontinuities.find((d) => d.id === 'S:wall:SA1')!;
  const pair = resolved.proximities.find((p) => p.between.includes(tangent.id) && p.between.includes(saddleZone.id))!;
  close(pair.distance, 600 - 125, 0.5);
});

test("a saddle on an exchanger's shell is measured to the tubesheet, not across it", () => {
  const head = { inside_diameter: 800, head_height: 200, thickness: 12, straight_flange_length: 50 };
  const { resolved } = resolve({
    components: [
      part('B', 'ellipsoidal_head', head, 0),
      part('C', 'cylindrical_shell', { inside_diameter: 800, thickness: 12, course_length: 800 }, 1),
      part('T', 'u_tube_tubesheet', {
        thickness: 80, flange_outside_diameter: 900, tube_pitch: 31.75, tube_outside_diameter: 25.4,
        tube_thickness: 2.1, tube_limit_radius: 260, tube_layout_angle: 30,
      }, 2),
      part('S', 'cylindrical_shell', { inside_diameter: 800, thickness: 12, course_length: 4000 }, 3),
      part('H', 'ellipsoidal_head', head, 4),
      part('SA', 'saddle_support', { saddle_angle: 120, saddle_width: 180 }, 0, 'S'),
    ],
    placements: { SA: shellSide(800, 0) },
    reversed: [],
  });
  // 800 from the tubesheet's face, where the bonnet's tangent line is 50 + 800 + 80 + 800 away.
  close(resolved.measured.SA.saddle_distance.value, 800, 1e-6);
});

test('a nozzle in a knuckle sits inside the knuckle-to-crown zone', () => {
  const { resolved } = resolve({
    components: [
      part('S', 'cylindrical_shell', { inside_diameter: 2000, thickness: 20, course_length: 2000 }, 0),
      part('H', 'torispherical_head', {
        inside_diameter: 2000, crown_radius: 2000, knuckle_radius: 200, thickness: 20, straight_flange_length: 40,
      }, 1),
      part('N', 'radial_nozzle', { nozzle_inside_diameter: 100, nozzle_thickness: 10, nozzle_outward_projection: 200 }, 0, 'H'),
    ],
    placements: { N: { anchor: 'head_crown', axialOffset: 750, azimuth: 0 } },
    reversed: [],
  });
  const knuckle = resolved.discontinuities.find((d) => d.kind === 'knuckle')!;
  assert.ok(knuckle, 'the crown-to-knuckle circle is a discontinuity');
  const pair = resolved.proximities.find((p) => p.between.includes(knuckle.id) && p.between.includes('H:opening:N'))!;
  assert.equal(pair.overlap, true, `${pair.distance} mm from the knuckle`);
  // Both on the head: one developed surface, its meridian and round it.
  assert.match(pair.basis, /one part/);
});

test('a skirt welded to the knuckle of the bottom head', () => {
  const { resolved, model } = resolve({
    components: [
      part('H', 'ellipsoidal_head', { inside_diameter: 2000, head_height: 500, thickness: 20, straight_flange_length: 0 }, 0),
      part('S', 'cylindrical_shell', { inside_diameter: 2000, thickness: 20, course_length: 3000 }, 1),
      part('SK', 'skirt_support', { inside_diameter: 1900, thickness: 16, course_length: 2500 }, 0, 'H'),
    ],
    placements: {},
    reversed: [],
  });
  const skirt = model.parts.find((p) => p.componentId === 'SK')!;
  assert.equal(skirt.status, 'drawn', skirt.message);
  assert.ok(kernel.isValid(skirt.solids[0]));
  // Placed by its own diameter: its mid-wall meets the head's outside.
  close(skirt.placement!.axialOffset, 958, 1e-9);
  // Built in the head's frame, which is turned over: the skirt runs downwards in the assembly's.
  const local = kernel.bounds(skirt.solids[0]);
  const [top, foot] = [toAssembly(local.min, skirt.transform)[2], toAssembly(local.max, skirt.transform)[2]];
  assert.ok(foot < -2500 && foot > -2700, `skirt foot at ${foot}`);
  assert.ok(top < 0 && top > -300, `skirt top at ${top}, below the tangent line and on the knuckle`);

  const attachment = resolved.discontinuities.find((d) => d.id === 'H:wall:SK')!;
  assert.equal(attachment.circumferential, null, 'a skirt goes all round');
  const junction = resolved.discontinuities.find((d) => d.kind === 'junction')!;
  const pair = resolved.proximities.find((p) => p.between.includes(attachment.id) && p.between.includes(junction.id))!;
  assert.equal(pair.overlap, true, `skirt weld ${pair.distance} mm from the head-to-shell junction`);
  assert.deepEqual(
    resolved.joints.filter((j) => j.sourceRule === 'host').map((j) => j.id),
    ['H:wall:SK~SK:attach']
  );
});

test("a lug's distance to a discontinuity is an upper bound: reported, never a fill", () => {
  const lug = (stated: number | undefined) =>
    resolve({
      components: [
        part('H', 'hemispherical_head', { inside_diameter: 2000, thickness: 20, straight_flange_length: 0 }, 0),
        part('S', 'cylindrical_shell', { inside_diameter: 2000, thickness: 20, course_length: 4000 }, 1),
        part('L', 'lug_support', {
          support_lug_height: 300, support_lug_projection: 200, support_lug_gusset_spacing: 150,
          support_lug_gusset_thickness: 15, support_lug_base_plate_thickness: 20,
          ...(stated === undefined ? {} : { support_to_discontinuity: stated }),
        }, 0, 'S'),
      ],
      placements: { L: shellSide(1000, 90) },
      reversed: [],
    }).resolved;

  const measured = lug(undefined).measured.L.support_to_discontinuity;
  assert.equal(measured.fillable, false);
  assert.match(measured.basis, /longitudinal \(Category A\) seams are not modelled, so this is an upper bound/);
  // The lug spans 320 mm, centred 1000 above the junction with the head.
  close(measured.value, 1000 - 160, 0.5);
  // Nearer than the geometry is a weld seam the assembly does not have: no contradiction.
  assert.deepEqual(lug(500).issues, []);
  // Further than the geometry allows is.
  assert.equal(lug(1200).issues.length, 1);
});

test('a circumferential seam between two equal courses is no discontinuity, but a lug measures to it', () => {
  const course = { inside_diameter: 2000, thickness: 20, course_length: 2000 };
  const { resolved } = resolve({
    components: [
      part('S1', 'cylindrical_shell', course, 0),
      part('S2', 'cylindrical_shell', course, 1),
      part('L', 'lug_support', {
        support_lug_height: 300, support_lug_projection: 200, support_lug_gusset_spacing: 150,
        support_lug_gusset_thickness: 15, support_lug_base_plate_thickness: 20,
      }, 0, 'S1'),
    ],
    placements: { L: shellSide(1800, 0) },
    reversed: [],
  });
  const seam = resolved.discontinuities.find((d) => d.kind === 'weld_seam')!;
  assert.equal(seam.category, 'B');
  assert.equal(resolved.discontinuities.filter((d) => d.kind === 'junction').length, 0);
  // A seam takes part in no overlap: it disturbs no membrane solution.
  assert.ok(resolved.proximities.every((p) => !p.between.includes(seam.id)));
  // The lug's 320 mm span, centred 1800 up the 2000 mm course, ends 40 short of the seam.
  close(resolved.measured.L.support_to_discontinuity.value, 40, 0.5);
});

test("a nozzle's w is measured from its pad's edge to the nearest change of the wall, and L_b between centres", () => {
  const padded = part('N2', 'radial_nozzle', { ...nozzle('N2').dimensions, pad_width: 100, pad_thickness: 15 }, 0, 'S1');
  const { resolved } = resolve({
    components: [
      part('S1', 'cylindrical_shell', { inside_diameter: 1000, thickness: 20, course_length: 1500 }, 0),
      part('H', 'ellipsoidal_head', { inside_diameter: 1000, head_height: 250, thickness: 20, straight_flange_length: 40 }, 1),
      { ...nozzle('N1'), hostId: 'S1' },
      padded,
    ],
    placements: { N1: shellSide(500, 0), N2: shellSide(1000, 0) },
    reversed: [],
  });
  // The head's straight flange continues the shell, so the wall first changes at its tangent line.
  const step = resolved.discontinuities.find((d) => d.kind === 'tangent_line')!;
  const [opening1, opening2] = ['S1:opening:N1', 'S1:opening:N2'].map((id) => resolved.discontinuities.find((d) => d.id === id)!);

  // From the far side of the pad — 115 neck plus 100 pad — to the tangent line, along the meridian.
  const w2 = resolved.measured.N2.discontinuity_distance;
  close(w2.value, step.meridional[0] - opening2.meridional[1], 1e-9);
  close(w2.value, 1500 + 40 - 1000 - 215, 1e-6);
  assert.equal(w2.fillable, true);
  assert.match(w2.basis, /tangent line \(curvature\) of H/);
  // CODAP's x is the same measure under its own symbol.
  assert.equal(resolved.measured.N2.distance_to_discontinuity.value, w2.value);
  close(resolved.measured.N1.discontinuity_distance.value, step.meridional[0] - opening1.meridional[1], 1e-9);

  // L_b: centre to centre, both at azimuth 0 and 500 apart along the shell.
  close(resolved.measured.N1.neighbour_centre_distance.value, 500, 1e-6);
  close(resolved.measured.N2.neighbour_centre_distance.value, 500, 1e-6);
});

test('a nozzle on a run with no change of wall has no w to measure, and a lone one no L_b', () => {
  const { resolved } = resolve({
    components: [part('S', 'cylindrical_shell', { inside_diameter: 1000, thickness: 20, course_length: 1500 }), nozzle('N1')],
    placements: { N1: shellSide(750, 0) },
    reversed: [],
  });
  assert.equal(resolved.measured.N1?.discontinuity_distance, undefined);
  assert.equal(resolved.measured.N1?.neighbour_centre_distance, undefined);
});

test("a nozzle's w runs past a tapered course step to the next change of wall", () => {
  // RCC-M J 3241.3 (DBR's ruling, 2026-12-11): a step faired 3:1 is not a major discontinuity,
  // its local bending being what the taper removes; an untapered one stays a junction.
  const { resolved } = resolve({
    components: [
      part('S1', 'cylindrical_shell', { inside_diameter: 1000, thickness: 20, course_length: 1500 }, 0),
      part('S2', 'cylindrical_shell', { inside_diameter: 1000, thickness: 30, course_length: 1500 }, 1),
      part('H', 'ellipsoidal_head', { inside_diameter: 1000, head_height: 250, thickness: 30, straight_flange_length: 40 }, 2),
      { ...nozzle('N1'), hostId: 'S1' },
    ],
    placements: { N1: shellSide(1000, 0) },
    reversed: [],
  });
  assert.equal(resolved.discontinuities.filter((d) => d.kind === 'junction').length, 0);
  const tangent = resolved.discontinuities.find((d) => d.kind === 'tangent_line')!;
  const opening = resolved.discontinuities.find((d) => d.id === 'S1:opening:N1')!;
  close(resolved.measured.N1.discontinuity_distance.value, tangent.meridional[0] - opening.meridional[1], 1e-9);
  assert.ok(resolved.measured.N1.discontinuity_distance.value > 1500);
});

test("w carries EN 13445-3 9.7.2's kind of the discontinuity: a cone's large and small ends, from either side", () => {
  // A 1000 → 600 cone at 30°: 400 of slant, its large end below. Every nozzle's nearest change of
  // wall is the cone's junction on its own side.
  const small = { nozzle_inside_diameter: 50, nozzle_thickness: 5, nozzle_outward_projection: 150 };
  const { resolved } = resolve({
    components: [
      part('S1', 'cylindrical_shell', { inside_diameter: 1000, thickness: 20, course_length: 1500 }, 0),
      part('C', 'conical_shell', { inside_diameter: 1000, thickness: 20, half_apex_angle: 30, small_end_diameter: 600 }, 1),
      part('S2', 'cylindrical_shell', { inside_diameter: 600, thickness: 20, course_length: 1500 }, 2),
      { ...nozzle('N1'), hostId: 'S1' },
      { ...nozzle('N2'), hostId: 'S2' },
      part('N3', 'radial_nozzle', small, 0, 'C'),
      part('N4', 'radial_nozzle', small, 0, 'C'),
    ],
    placements: { N1: shellSide(1200, 0), N2: shellSide(300, 0), N3: shellSide(80, 90), N4: shellSide(270, 270) },
    reversed: [],
  });
  const kind = (id: string) => resolved.measured[id]?.discontinuity_kind;
  // 9.7.2.1 a) and b): the cylinder below meets the cone's LARGE end, the one above its SMALL end.
  assert.equal(kind('N1')?.value, 1);
  assert.equal(kind('N2')?.value, 2);
  // 9.7.2.2 a) and b): in the cone itself, near each end.
  assert.equal(kind('N3')?.value, 4);
  assert.equal(kind('N4')?.value, 5);
  for (const id of ['N1', 'N2', 'N3', 'N4']) {
    assert.equal(kind(id)?.unit, 'none');
    assert.equal(kind(id)?.fillable, true);
  }
  assert.match(kind('N2')!.basis, /9\.7\.2\.1 b\).*small end/);
  // Stated otherwise, a kind is contradicted outright: there is no tolerance on a kind.
  const stated = resolve({
    components: [
      part('S1', 'cylindrical_shell', { inside_diameter: 1000, thickness: 20, course_length: 1500 }, 0),
      part('C', 'conical_shell', { inside_diameter: 1000, thickness: 20, half_apex_angle: 30, small_end_diameter: 600 }, 1),
      { ...nozzle('N1'), hostId: 'S1', dimensions: { ...nozzle('N1').dimensions, discontinuity_kind: 2 } },
    ],
    placements: { N1: shellSide(1200, 0) },
    reversed: [],
  });
  assert.ok(stated.resolved.issues.some((i) => i.componentId === 'N1' && i.symbol === 'discontinuity_kind'));
});

test('a dished end gives kind 1 to the cylinder and 7 to a hemispherical end; an elliptical end has none', () => {
  const { resolved } = resolve({
    components: [
      part('H1', 'hemispherical_head', { inside_diameter: 1000, thickness: 20 }, 0),
      part('S', 'cylindrical_shell', { inside_diameter: 1000, thickness: 20, course_length: 1500 }, 1),
      part('H2', 'ellipsoidal_head', { inside_diameter: 1000, head_height: 250, thickness: 20, straight_flange_length: 40 }, 2),
      { ...nozzle('N1'), hostId: 'S' },
      part('N2', 'radial_nozzle', { nozzle_inside_diameter: 100, nozzle_thickness: 10, nozzle_outward_projection: 200 }, 0, 'H1'),
      part('N3', 'radial_nozzle', { nozzle_inside_diameter: 100, nozzle_thickness: 10, nozzle_outward_projection: 200 }, 0, 'H2'),
    ],
    placements: {
      N1: shellSide(1300, 0),
      N2: { anchor: 'head_normal', axialOffset: 300, azimuth: 0 },
      N3: { anchor: 'head_normal', axialOffset: 300, azimuth: 0 },
    },
    reversed: [],
  });
  assert.equal(resolved.measured.N1.discontinuity_kind?.value, 1);
  assert.equal(resolved.measured.N2.discontinuity_kind?.value, 7);
  // 9.7.2.4 measures an opening in an elliptical end to a point on the end itself, not a junction:
  // w is still reported, its kind is not one of the seven.
  assert.ok(resolved.measured.N3.discontinuity_distance);
  assert.equal(resolved.measured.N3.discontinuity_kind, undefined);
});

test('an expansion element is a discontinuity for what it is: kind 2 beside a flanged-and-flued joint, 3 beside a bellows', () => {
  // Both end in plain cylinders matching the courses, so nothing differs at their welds; the
  // flanged-and-flued joint carries a moment as a bellows does not, so it takes the full clearance.
  const run = (id: string, kind: string, dimensions: Record<string, number>) =>
    resolve({
      components: [
        part('S1', 'cylindrical_shell', { inside_diameter: 1000, thickness: 12, course_length: 1500 }, 0),
        part(id, kind, dimensions, 1),
        part('S2', 'cylindrical_shell', { inside_diameter: 1000, thickness: 12, course_length: 1500 }, 2),
        { ...nozzle('N1'), hostId: 'S1' },
      ],
      placements: { N1: shellSide(1200, 0) },
      reversed: [],
    }).resolved;

  const joint = run('J', 'flanged_and_flued_expansion_joint', { inside_diameter: 1000, thickness: 12 });
  assert.equal(joint.measured.N1.discontinuity_kind?.value, 2);
  assert.match(joint.measured.N1.discontinuity_kind!.basis, /9\.7\.2\.1 b\).*flanged-and-flued.*flexible element/);
  assert.ok(joint.measured.N1.discontinuity_distance.value > 0);

  const bellows = run('B', 'u_shaped_bellows_as_formed', {
    bellows_inside_diameter: 1000, thickness: 1.2, ply_count: 2, convolution_height: 60, convolution_pitch: 50,
    convolution_count: 6, end_tangent_length: 30,
  });
  assert.equal(bellows.measured.N1.discontinuity_kind?.value, 3);
});
