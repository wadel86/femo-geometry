// The head details: each formed head shown as a section and a plan, with its holes where their bores
// meet its mean surface. These are the fourth fabrication drawings, after the general arrangement,
// the nozzle details and the shell development (TRESCA 3D, 2026-12-05). Every expected figure is
// worked by hand from the ellipse, never read back from the sheet. The dimensions are generic.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../src/definition.ts';
import { headDetails, headsOf } from '../src/drawing/headDetails.ts';
import { DrawingError } from '../src/drawing/sheet.ts';
import { kernel, part } from './fixtures.ts';

const D = 1200;
const T = 12;
const SF = 50;
const NECK = { nozzle_inside_diameter: 150, nozzle_thickness: 10, nozzle_outward_projection: 200 };
const named = (component: ComponentDefinition, name: string): ComponentDefinition => ({ ...component, name });
const ellipsoidal = (id: string, position: number) =>
  named(part(id, 'ellipsoidal_head', { inside_diameter: D, head_height: D / 4, thickness: T, straight_flange_length: SF }, position), `${id} head`);
const course = part('S1', 'cylindrical_shell', { inside_diameter: D, thickness: T, course_length: 1500 }, 1);

const build = (definition: AssemblyDefinition) => new AssemblyBuilder(kernel).build(definition);
const draw = (definition: AssemblyDefinition) =>
  headDetails(definition, build(definition), kernel, { title: 'Test vessel', revision: 'rev', date: '2026-12-05' });
const texts = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));

const vessel: AssemblyDefinition = {
  components: [
    ellipsoidal('H1', 0),
    course,
    ellipsoidal('H2', 2),
    named(part('N4', 'radial_nozzle', NECK, 10, 'H2'), 'N4 relief'),
    named(part('N5', 'radial_nozzle', { ...NECK, nozzle_inside_diameter: 200 }, 11, 'H2'), 'N5 vapour'),
  ],
  placements: {
    N4: { anchor: 'head_normal', axialOffset: 400, azimuth: 30 },
    N5: { anchor: 'head_crown', axialOffset: 0, azimuth: 0 },
  },
  reversed: [],
};

test('a nozzle normal to a 2:1 head is found where the ellipse puts it: its angle, radius and height', () => {
  const { heads } = headsOf(vessel, build(vessel));
  assert.deepEqual(
    heads.map((h) => [h.part.componentId, h.facing]),
    [
      ['H2', 1],
      ['H1', -1],
    ]
  );
  const n4 = heads[0]!.holes.find((h) => h.mark === 'N4')!;
  // On the inside ellipse, a = 600 and b = 300; r = 400 is at z = b·√(1 − (r/a)²) = 223.61. The
  // normal there is ∝ (r/a², z/b²), at atan[(r/a²)/(z/b²)] to the axis. The hole's centre is found
  // half the wall further out along that normal, on the mean surface.
  const [a, b, r] = [D / 2, D / 4, 400];
  const z = b * Math.sqrt(1 - (r / a) ** 2);
  const angle = Math.atan(r / a ** 2 / (z / b ** 2));
  assert.ok(Math.abs(n4.angle - (angle * 180) / Math.PI) < 0.05, `angle ${n4.angle}`);
  assert.ok(Math.abs(n4.radius - (r + (T / 2) * Math.sin(angle))) < 0.3, `radius ${n4.radius}`);
  assert.ok(Math.abs(n4.height - (z + (T / 2) * Math.cos(angle))) < 0.3, `height ${n4.height}`);
  assert.equal(n4.azimuth, 30);
  // Leaning to the axis, its outline on the plan is no longer a circle: narrower along its lean.
  const across = n4.plan.map((q) => Math.hypot(q[0] - n4.centre[0], q[1] - n4.centre[1]));
  assert.ok(Math.max(...across) - Math.min(...across) > 5, 'a leaning hole projects as an oval');

  const n5 = heads[0]!.holes.find((h) => h.mark === 'N5')!;
  assert.equal(n5.azimuth, null);
  assert.ok(n5.radius < 0.5);
  assert.equal(n5.angle, 0);
});

test('the sheet carries what a head is ordered by, and a marking-out row per hole', () => {
  const words = texts(draw(vessel));
  for (const w of ['HEAD DETAILS', 'MARKING OUT', `Ø${D} ID`, String(D / 4), `SF ${SF}`, 'H2 — head', 'H1 — head']) {
    assert.ok(words.includes(w), `${w} missing from: ${words.join(' | ')}`);
  }
  assert.ok(words.some((w) => w.startsWith(`Ellipsoidal 2:1, Ø${D + 2 * T} OD × ${T}  1:`)), words.join(' | '));
  const row = words.lastIndexOf('N5');
  assert.deepEqual(words.slice(row, row + 7), ['N5', 'H2', 'on axis', '0', String(D / 4 + T / 2), '∥ vessel', '220']);
});

test('a torispherical head is ordered by its crown and knuckle radii', () => {
  const tori: AssemblyDefinition = {
    components: [
      named(part('H1', 'torispherical_head', { inside_diameter: D, crown_radius: D, knuckle_radius: 120, thickness: T, straight_flange_length: SF }, 0), 'H1 head'),
      course,
      ellipsoidal('H2', 2),
    ],
    placements: {},
    reversed: [],
  };
  const words = texts(draw(tori));
  assert.ok(words.some((w) => w.startsWith(`Torispherical, crown R ${D}, knuckle r 120, Ø${D + 2 * T} OD`)), words.join(' | '));
});

test('a vessel with no formed head has no head to detail, and says so', () => {
  const plain: AssemblyDefinition = { components: [course], placements: {}, reversed: [] };
  assert.throws(() => draw(plain), (e: unknown) => e instanceof DrawingError && /no formed head/.test((e as Error).message));
});
