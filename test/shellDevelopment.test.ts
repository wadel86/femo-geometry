// The shell development: each rolled course unrolled on its mean diameter, with its holes unrolled
// to their true shape. These are the third fabrication drawings, after the general arrangement and
// the nozzle details (TRESCA 3D, 2026-12-05). Every expected figure is worked by hand from the
// geometry, never read back from the sheet. The dimensions are generic, not any real vessel's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../src/definition.ts';
import { DrawingError } from '../src/drawing/sheet.ts';
import { coursesOf, seamClearOf, shellDevelopment } from '../src/drawing/shellDevelopment.ts';
import { kernel, part } from './fixtures.ts';

const D = 1200;
const T = 12;
const RM = (D + T) / 2;
const NECK = { nozzle_inside_diameter: 150, nozzle_thickness: 10, nozzle_outward_projection: 200 };
const named = (component: ComponentDefinition, name: string): ComponentDefinition => ({ ...component, name });
const head = (id: string, position: number, d = D) =>
  part(id, 'ellipsoidal_head', { inside_diameter: d, head_height: d / 4, thickness: T, straight_flange_length: 0 }, position);
const course = (id: string, position: number, length = 1800) =>
  named(part(id, 'cylindrical_shell', { inside_diameter: D, thickness: T, course_length: length }, position), `${id} course`);

const build = (definition: AssemblyDefinition) => new AssemblyBuilder(kernel).build(definition);
const draw = (definition: AssemblyDefinition) =>
  shellDevelopment(definition, build(definition), kernel, { title: 'Test vessel', revision: 'rev', date: '2026-12-05' });
const texts = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));

const drum: AssemblyDefinition = {
  components: [head('H1', 0), course('S1', 1), head('H2', 2), named(part('N1', 'radial_nozzle', NECK, 10, 'S1'), 'N1 inlet')],
  placements: { N1: { anchor: 'shell_side', axialOffset: 600, azimuth: 90 } },
  reversed: [],
};

test('a course unrolls to πDm by its length, and a radial hole to its true shape on the mean surface', () => {
  const { courses } = coursesOf(drum, build(drum));
  assert.equal(courses.length, 1);
  const [s1] = courses;
  assert.equal(s1!.seam, 0, 'nothing comes near azimuth 0, so the seam stays where it is swept from');
  const [hole] = s1!.openings;
  assert.equal(hole!.mark, 'N1');
  // The hole is the neck's outside, Ø170, set in. Round the shell it spans 2·Rm·asin(r/Rm) of arc;
  // along the axis it spans exactly its diameter.
  const r = hole!.placed.opening.radius;
  assert.equal(r, 85);
  const round = hole!.outline.map(([d]) => (d * Math.PI * RM) / 180);
  const up = hole!.outline.map(([, z]) => z);
  const width = Math.max(...round) - Math.min(...round);
  const height = Math.max(...up) - Math.min(...up);
  assert.ok(Math.abs(width - 2 * RM * Math.asin(r / RM)) < 0.05, `width ${width}`);
  assert.ok(Math.abs(height - 2 * r) < 0.05, `height ${height}`);
  assert.ok(width > height, 'a radial hole unrolls wider round the shell than it is tall');

  const words = texts(draw(drum));
  for (const w of ['SHELL DEVELOPMENT', 'MARKING OUT', `${Math.round(Math.PI * 2 * RM)} = π × ${2 * RM}`, '1800', 'SEAM 0°', 'S1 — course']) {
    assert.ok(words.includes(w), `${w} missing from: ${words.join(' | ')}`);
  }
  assert.ok(words.some((w) => w.startsWith(`Ø${2 * RM} mean × ${T}  1:`)), words.join(' | '));
  // Marked out 90° round from the seam on the mean radius, 600 up from the lower edge.
  // The table's row, after the mark on the development itself.
  const row = words.lastIndexOf('N1');
  assert.deepEqual(words.slice(row, row + 6), ['N1', 'S1', String(Math.round((Math.PI * RM) / 2)), '600', '171 × 170', '170']);
});

test('a seam an opening reaches is moved mid-way across the widest gap, and a course welded to it is staggered', () => {
  const vessel: AssemblyDefinition = {
    components: [
      head('H1', 0),
      course('S1', 1),
      course('S2', 2, 1200),
      course('S3', 3, 1200),
      head('H2', 4),
      named(part('N1', 'radial_nozzle', NECK, 10, 'S1'), 'N1 inlet'),
    ],
    placements: { N1: { anchor: 'shell_side', axialOffset: 600, azimuth: 0 } },
    reversed: [],
  };
  const { courses } = coursesOf(vessel, build(vessel));
  assert.deepEqual(
    courses.map((c) => c.part.componentId),
    ['S1', 'S2', 'S3']
  );
  // N1 sits on S1's seam, so the seam goes opposite it. S2 has no opening, but its seam would meet
  // S1's at their joint, which lies at 180°, so it goes back to 0°. S3 has the same problem with
  // S2's seam and is turned back to 180°.
  assert.deepEqual(
    courses.map((c) => c.seam),
    [180, 0, 180]
  );
});

test('a cone unrolls to an annular sector of 360°·sin α, its hole marked along the arc and up the slant', () => {
  const vessel: AssemblyDefinition = {
    components: [
      head('H1', 0),
      course('S1', 1),
      named(part('C1', 'conical_shell', { inside_diameter: D, small_end_diameter: 800, half_apex_angle: 30, thickness: T }, 2), 'C1 transition'),
      named(part('S2', 'cylindrical_shell', { inside_diameter: 800, thickness: T, course_length: 1000 }, 3), 'S2 upper course'),
      head('H2', 4, 800),
      named(part('N3', 'radial_nozzle', { ...NECK, nozzle_inside_diameter: 80, nozzle_thickness: 8 }, 10, 'C1'), 'N3 vent'),
    ],
    placements: { N3: { anchor: 'shell_side', axialOffset: 150, azimuth: 90 } },
    reversed: [],
  };
  const { courses } = coursesOf(vessel, build(vessel));
  const cone = courses.find((c) => c.part.componentId === 'C1')!;
  const [r0, z0] = cone.lower;
  const [r1, z1] = cone.upper;
  const sin = (r0 - r1) / Math.hypot(r0 - r1, z1 - z0);
  assert.ok(Math.abs(sin - 0.5) < 1e-6, `sin α ${sin}`);
  const words = texts(draw(vessel));
  assert.ok(words.includes(`R ${Math.round(r0 / sin)} / R ${Math.round(r1 / sin)}, 180.0°`), words.join(' | '));
  // The vent's centre: its height above the large end over cos α up the slant, and its angle from
  // the seam times sin α along the arc at its own distance from the apex.
  const [hole] = cone.openings;
  const slant = (hole!.z - z0) / Math.sqrt(1 - sin * sin);
  const rho = (r0 - (r0 - r1) * ((hole!.z - z0) / (z1 - z0))) / sin;
  const arc = (rho * hole!.azimuth * sin * Math.PI) / 180;
  const row = words.lastIndexOf('N3');
  assert.deepEqual(words.slice(row, row + 4), ['N3', 'C1', String(Math.round(arc)), String(Math.round(slant))]);
});

test('the seam rule: untouched at 0, else mid-way across the widest gap between obstacles', () => {
  assert.equal(seamClearOf([]), 0);
  assert.equal(seamClearOf([{ azimuth: 90, half: 10 }]), 0);
  assert.equal(seamClearOf([{ azimuth: 0, half: 10 }]), 180);
  // Gaps run edge to edge: an obstacle over 338°..2° and one over 95°..105° leave 105°..338°.
  assert.equal(seamClearOf([{ azimuth: 350, half: 12 }, { azimuth: 100, half: 5 }]), 221.5);
});

test('a vessel with no rolled course has nothing to develop, and says so', () => {
  const ball: AssemblyDefinition = { components: [head('H1', 0), head('H2', 1)], placements: {}, reversed: [] };
  assert.throws(() => draw(ball), (e: unknown) => e instanceof DrawingError && /nothing to develop/.test((e as Error).message));
});
