// The nozzle detail sheet: each nozzle cut through its own axis, its figures read from the built
// neck and the section, never retyped from the definition (TRESCA 3D, 2026-12-05, the second of
// the fabrication drawings after the general arrangement). Generic dimensions, not any real
// vessel's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../src/definition.ts';
import { DrawingError } from '../src/drawing/sheet.ts';
import { nozzleDetails } from '../src/drawing/nozzleDetails.ts';
import { kernel, part } from './fixtures.ts';

const D = 1200;
const T = 12;
const NECK = { nozzle_inside_diameter: 150, nozzle_thickness: 10, nozzle_outward_projection: 200 };
const head = (id: string, position: number) =>
  part(id, 'ellipsoidal_head', { inside_diameter: D, head_height: D / 4, thickness: T, straight_flange_length: 0 }, position);
const named = (component: ComponentDefinition, name: string): ComponentDefinition => ({ ...component, name });
const run = () => [head('H1', 0), part('S', 'cylindrical_shell', { inside_diameter: D, thickness: T, course_length: 1800 }, 1), head('H2', 2)];

const vessel: AssemblyDefinition = {
  components: [
    ...run(),
    named(part('N1', 'radial_nozzle', { ...NECK, pad_width: 100, pad_thickness: 10 }, 10, 'S'), 'N1 inlet'),
    named(part('N2', 'radial_nozzle', { ...NECK, nozzle_inside_diameter: 50, nozzle_thickness: 5 }, 11, 'S'), 'N2 drain'),
  ],
  placements: {
    N1: { anchor: 'shell_side', axialOffset: 600, azimuth: 90 },
    N2: { anchor: 'shell_side', axialOffset: 1200, azimuth: 270 },
  },
  reversed: [],
};

const draw = (definition: AssemblyDefinition) =>
  nozzleDetails(definition, new AssemblyBuilder(kernel).build(definition), kernel, { title: 'Test vessel', revision: 'rev', date: '2026-12-05' });
const texts = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));

test('every nozzle gets a detail: its bore, its outside diameter, its walls and its pad, read from the built neck', () => {
  const svg = draw(vessel);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="(420|594|841|1189)mm"/);
  const words = texts(svg);
  for (const w of ['DETAIL N1 — inlet', 'DETAIL N2 — drain', 'Ø150 bore', 'Ø170 OD', 'Ø50 bore', 'Ø60 OD', 'Neck wall 10', 'Neck wall 5', 'Pad 100 wide × 10']) {
    assert.ok(words.includes(w), `${w} missing from: ${words.join(' | ')}`);
  }
  // The pad belongs to N1 alone.
  assert.equal(words.filter((w) => w.startsWith('Pad ')).length, 1);
  assert.equal(words.filter((w) => w === `S wall ${T}`).length, 2, words.join(' | '));
  assert.ok(words.includes('NOZZLE DETAILS'));
  assert.ok(words.includes('Test vessel'));
  // Each cut face is hatched, by a pattern of its own.
  assert.match(svg, /<pattern id="h0-0"/);
  assert.match(svg, /fill="url\(#h1-/);
});

test('the projection is measured on the section, from the shell outside surface to the neck end', () => {
  const words = texts(draw(vessel));
  // A radial neck on a cylinder: the section through its axis and the vessel's meets the shell on a
  // generatrix, so the shell's outside beside the neck is the surface the projection is stated from.
  assert.equal(words.filter((w) => w === '200').length, 2, words.join(' | '));
});

test('a vessel with no nozzle has no detail to draw, and says so', () => {
  const plain: AssemblyDefinition = { components: run(), placements: {}, reversed: [] };
  assert.throws(() => draw(plain), (e: unknown) => e instanceof DrawingError && /no nozzle with a neck/.test((e as Error).message));
});
