// Two openings in one wall whose edges meet, or come nearer than OPENING_CLEARANCE, leave one hole's
// outline touching the other's: the defect an edge on a course's end caused on E-101's shell, from
// another direction. Refused rather than nudged, as that one is (TRESCA 3D, 2026-12-05, following
// the user's ruling of 2026-11-26). Generic dimensions, not any real vessel's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import { OPENING_CLEARANCE } from '../src/builders/placing.ts';
import type { AssemblyDefinition, Placement } from '../src/definition.ts';
import { kernel, part } from './fixtures.ts';

const D = 1200;
const T = 12;
const NECK = { nozzle_inside_diameter: 180, nozzle_thickness: 10, nozzle_outward_projection: 200 }; // 200 outside
const R = 100;
const AT = 400;

const vessel = (first: Placement, second: Placement): AssemblyDefinition => ({
  components: [
    part('H1', 'ellipsoidal_head', { inside_diameter: D, head_height: D / 4, thickness: T, straight_flange_length: 0 }, 0),
    part('S', 'cylindrical_shell', { inside_diameter: D, thickness: T, course_length: 1200 }, 1),
    part('H2', 'ellipsoidal_head', { inside_diameter: D, head_height: D / 4, thickness: T, straight_flange_length: 0 }, 2),
    part('N1', 'radial_nozzle', NECK, 0, 'S'),
    part('N2', 'radial_nozzle', NECK, 0, 'S'),
  ],
  placements: { N1: first, N2: second },
  reversed: [],
});
const side = (axialOffset: number, azimuth = 45): Placement => ({ anchor: 'shell_side', axialOffset, azimuth });
const build = (definition: AssemblyDefinition) => {
  const model = new AssemblyBuilder(kernel).build(definition);
  const of = (id: string) => model.parts.find((p) => p.componentId === id)!;
  return { n1: of('N1'), n2: of('N2'), shell: of('S') };
};

test('two openings whose edges meet: the one stated later is refused, the other is still cut', () => {
  const { n1, n2, shell } = build(vessel(side(AT), side(AT + 2 * R)));
  assert.equal(n1.status, 'drawn');
  assert.equal(n2.status, 'failed');
  assert.match(n2.message ?? '', /^N2: its opening meets N1's on S: the two holes touch.*at least 0\.1 mm apart, or make them one opening/);
  assert.equal(n2.scope?.reason, 'out_of_scope');
  assert.equal(shell.status, 'drawn');
  assert.deepEqual(shell.openings.map((o) => o.componentId), ['N1']);
  assert.ok(kernel.isValid(shell.solids[0]!));
});

test('within the clearance it is refused too, and the remaining move is stated', () => {
  const { n2 } = build(vessel(side(AT), side(AT + 2 * R + 0.04)));
  assert.equal(n2.status, 'failed');
  assert.match(n2.message ?? '', /0\.04 mm from N1's on S: tangent.*at least 0\.06 mm further apart/);
  assert.equal(n2.scope?.limit, `≥ ${OPENING_CLEARANCE} mm, clear of it`);
});

test('at the clearance both are drawn and the course carries both holes', () => {
  const { n1, n2, shell } = build(vessel(side(AT), side(AT + 2 * R + OPENING_CLEARANCE)));
  assert.equal(n1.status, 'drawn');
  assert.equal(n2.status, 'drawn', n2.message);
  assert.deepEqual(shell.openings.map((o) => o.componentId).sort(), ['N1', 'N2']);
  assert.ok(kernel.isValid(shell.solids[0]!));
});

test('round the course, holes that run into each other on the inside surface are refused', () => {
  // 100 mm holes on a 600 mm inside radius: each spans asin(100/600) = 9.59° either side of its
  // axis there, so 18° apart they overlap inside the wall though their axes are well apart.
  const { n2 } = build(vessel(side(AT, 45), side(AT, 63)));
  assert.equal(n2.status, 'failed');
  assert.match(n2.message ?? '', /meets N1's on S/);
});

test('which one is refused follows the definition, not the placement', () => {
  const definition = vessel(side(AT + 2 * R), side(AT));
  const { n1, n2 } = build({ ...definition, components: [...definition.components].reverse() });
  // N2 is now stated first, so N1 is the one refused, wherever each stands.
  assert.equal(n2.status, 'drawn');
  assert.equal(n1.status, 'failed');
  assert.match(n1.message ?? '', /^N1: its opening meets N2's on S/);
});
