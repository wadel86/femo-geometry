// The general arrangement drawing: every figure on it read from the built model, a vertical vessel
// and a horizontal one sharing the same code (TRESCA 3D, 2026-12-05, after the user's ruling that
// the modeller is a vessel modeller and dimensioned drawings are its next step). Generic
// dimensions, not any real vessel's.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../src/definition.ts';
import { DrawingError, generalArrangement } from '../src/drawing/generalArrangement.ts';
import { kernel, part } from './fixtures.ts';

const D = 1200;
const T = 12;
const COURSE = 1800;
const NECK = { nozzle_inside_diameter: 150, nozzle_thickness: 10, nozzle_outward_projection: 200 };
const head = (id: string, position: number) =>
  part(id, 'ellipsoidal_head', { inside_diameter: D, head_height: D / 4, thickness: T, straight_flange_length: 0 }, position);
const named = (component: ComponentDefinition, name: string): ComponentDefinition => ({ ...component, name });

const run = () => [head('H1', 0), part('S', 'cylindrical_shell', { inside_diameter: D, thickness: T, course_length: COURSE }, 1), head('H2', 2)];

const vertical: AssemblyDefinition = {
  components: [
    ...run(),
    named(part('N1', 'radial_nozzle', NECK, 10, 'S'), 'N1 inlet'),
    // No tag in its name: it is given the next free N-number and its whole name is its service.
    named(part('OUT', 'radial_nozzle', NECK, 11, 'S'), 'outlet'),
  ],
  placements: {
    N1: { anchor: 'shell_side', axialOffset: 400, azimuth: 90 },
    OUT: { anchor: 'shell_side', axialOffset: 1300, azimuth: 270 },
  },
  reversed: [],
};

const draw = (definition: AssemblyDefinition, title = 'Test vessel') =>
  generalArrangement(definition, new AssemblyBuilder(kernel).build(definition), kernel, { title, revision: 'rev', date: '2026-12-05' });
/** The text of every <text> element, in order. */
const texts = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));

test('a vertical vessel: its lengths, its diameter and where each opening stands, measured from the bottom TL', () => {
  const svg = draw(vertical);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="(420|594|841|1189)mm"/);
  const words = texts(svg);
  // The heads carry no straight flange, so the tangent lines are the course's two ends.
  assert.ok(words.includes(`${COURSE} TL-TL`), words.join(' | '));
  assert.ok(words.includes(`${COURSE + 2 * (D / 4 + T)} overall`), words.join(' | '));
  assert.ok(words.includes(`ID ${D}`));
  assert.ok(words.includes('N1  400'));
  assert.ok(words.includes('N2  1300'));
  assert.ok(words.includes('0 bottom TL'));
  // The schedule: mark, service, bore, wall, projection, location, orientation.
  for (const row of [
    ['N1', 'inlet', '150', '10', '200', '400 from bottom TL', '90°'],
    ['N2', 'outlet', '150', '10', '200', '1300 from bottom TL', '270°'],
  ]) {
    const at = words.indexOf(row[0]!, words.indexOf('Orient.'));
    assert.deepEqual(words.slice(at, at + row.length), row);
  }
  // Seen from above, the arms read the definition's own angles where they lie.
  for (const angle of ['0°', '90°', '180°', '270°']) assert.ok(words.includes(angle));
  assert.ok(words.includes('ORIENTATION, LOOKING DOWN  1:' + words.find((w) => w.startsWith('ORIENTATION'))!.split('1:')[1]));
  assert.ok(words.includes('Test vessel'));
  assert.ok(words.includes('rev'));
  // Both sides of the shell are seen: the view carries visible and hidden lines.
  assert.match(svg, /class="visible"/);
  assert.match(svg, /<path d="M[^"]+" class="hidden"\/>/);
});

test('a vessel on saddles lies down: its top is the side away from the saddles, in both views', () => {
  const saddle = { saddle_angle: 120, saddle_width: 200, wear_plate_thickness: 10, support_span: 1200, head_depth: D / 4, saddle_load: 50000 };
  const definition: AssemblyDefinition = {
    components: [
      ...run(),
      part('SA1', 'saddle_support', saddle, 10, 'S'),
      part('SA2', 'saddle_support', saddle, 11, 'S'),
      named(part('N1', 'radial_nozzle', NECK, 12, 'S'), 'N1 vent'),
    ],
    placements: {
      SA1: { anchor: 'shell_side', axialOffset: 300, azimuth: 0 },
      SA2: { anchor: 'shell_side', axialOffset: 1500, azimuth: 0 },
      N1: { anchor: 'shell_side', axialOffset: 900, azimuth: 180 },
    },
    reversed: [],
  };
  const svg = draw(definition);
  const words = texts(svg);
  assert.ok(words.includes('N1  900'));
  assert.ok(words.includes('0 left TL'));
  // Looking from the datum end with the saddles down: 180° at the top, 0° at the bottom, and the
  // angle running clockwise — 270° on the right, 90° on the left.
  const arms = words.filter((w) => /^\d+°$/.test(w)).slice(0, 4);
  assert.deepEqual(arms, ['270°', '180°', '90°', '0°']);
  assert.ok(words.some((w) => w.includes('clockwise looking from the datum end')));
  assert.ok(words.includes('ORIENTATION, LOOKING FROM THE DATUM END  1:' + words.find((w) => w.startsWith('ORIENTATION'))!.split('1:')[1]));
});

test('design data, worded by the caller, is a table under the nozzle schedule; none, no table', () => {
  const model = new AssemblyBuilder(kernel).build(vertical);
  const designData = [
    { label: 'Design pressure', value: '1.6 MPa' },
    { label: 'Design temperature', value: '250 °C' },
    { label: 'Corrosion allowance', value: '3 mm' },
    { label: 'Blank', value: ' ' },
  ];
  const svg = generalArrangement(vertical, model, kernel, { title: 'Test vessel', designData });
  const words = texts(svg);
  const heading = words.indexOf('DESIGN DATA');
  assert.ok(heading > words.indexOf('NOZZLE SCHEDULE'), 'below the nozzle schedule');
  assert.deepEqual(words.slice(heading + 1, heading + 7), ['Design pressure', '1.6 MPa', 'Design temperature', '250 °C', 'Corrosion allowance', '3 mm']);
  assert.ok(!words.includes('Blank'), 'a row with nothing to say is left out');
  // Its rows sit above the notes, which sit above the title block: nothing overlaps.
  const yOf = (word: string) => Number(svg.match(new RegExp(`<text[^>]*y="([\\d.]+)"[^>]*>${word}</text>`))![1]);
  assert.ok(yOf('3 mm') < yOf('NOTES'), 'the table ends before the notes begin');
  assert.ok(!texts(generalArrangement(vertical, model, kernel, { title: 'Test vessel' })).includes('DESIGN DATA'));
});

test('the masses follow the design data: empty from the parts list, full of water from every chamber; no density, no rows', () => {
  const model = new AssemblyBuilder(kernel).build(vertical);
  const steel = { grade: 'Test steel', density: 7850 };
  const materials = Object.fromEntries(vertical.components.map((c) => [c.id, steel]));
  const designData = [{ label: 'Design pressure', value: '1.6 MPa' }];
  const words = texts(generalArrangement(vertical, model, kernel, { title: 'Test vessel', designData, materials }));
  const value = (label: string) => words[words.indexOf(label) + 1]!;
  assert.deepEqual(
    words.slice(words.indexOf('DESIGN DATA') + 1).filter((_, i) => i % 2 === 0).slice(0, 4),
    ['Design pressure', 'Empty mass', 'Internal volume', 'Mass full of water']
  );
  const empty = Number(value('Empty mass').replace(' kg', ''));
  const volume = Number(value('Internal volume').replace(' m³', ''));
  // The run alone, by hand: the course and two 2:1 heads. Each nozzle adds its bore, to its outer end.
  const run = Math.PI * 600 ** 2 * COURSE + 2 * (2 / 3) * Math.PI * 600 ** 2 * 300;
  assert.ok(volume * 1e9 > run && volume * 1e9 < run + 2 * Math.PI * 75 ** 2 * 250, `${volume} m³ is the run and two bores`);
  assert.ok(Math.abs(Number(value('Mass full of water').replace(' kg', '')) - (empty + volume * 1000)) <= 1.5, 'empty plus the water');

  // One part without a density: the empty mass is a lower bound, and the full one is withheld.
  const short = { ...materials, OUT: { grade: 'Unknown' } };
  const partial = texts(generalArrangement(vertical, model, kernel, { title: 'Test vessel', materials: short }));
  assert.match(partial[partial.indexOf('Empty mass') + 1]!, /^at least \d+ kg, 1 part without a density$/);
  assert.equal(partial[partial.indexOf('Mass full of water') + 1], 'not given: the empty mass is incomplete');

  assert.ok(!texts(generalArrangement(vertical, model, kernel, { title: 'Test vessel' })).includes('Empty mass'));
  assert.ok(!words.some((w) => w.includes('as drawn:')), 'nothing idealised, no note');
});

test('an exchanger is filled tubes and all, its undrilled tubesheets weighed and filled as drilled', () => {
  const exchanger: AssemblyDefinition = JSON.parse(readFileSync(new URL('./fixtures/generic/fixed-exchanger-on-saddles.json', import.meta.url), 'utf8'));
  const materials = Object.fromEntries(exchanger.components.map((c) => [c.id, { grade: 'Test steel', density: 7850 }]));
  const svg = generalArrangement(exchanger, new AssemblyBuilder(kernel).build(exchanger), kernel, { title: 'Test exchanger', materials });
  const words = texts(svg);
  assert.match(words[words.indexOf('Internal volume') + 1]!, /^1\.05\d m³$/);
  assert.match(words[words.indexOf('Mass full of water') + 1]!, /^\d+ kg$/);
  // Both tubesheets say what their idealisation changes, so no mass is of a drawing alone.
  assert.ok(!words.join(' ').includes('as drawn:'));
  // One that does not is named — the note may wrap, so read the whole sheet's text.
  const model = new AssemblyBuilder(kernel).build(exchanger);
  const silent = {
    ...model,
    parts: model.parts.map((p) => (p.componentId === 'T1' ? { ...p, idealisations: p.idealisations!.map((i) => ({ ...i, excessVolume: undefined })) } : p)),
  };
  assert.match(texts(generalArrangement(exchanger, silent, kernel, { title: 'Test exchanger', materials })).join(' '), /Masses and volume are of the parts as drawn: Front tubesheet is drawn/);
});

test('nothing built, nothing drawn: refused rather than an empty sheet', () => {
  const definition: AssemblyDefinition = {
    components: [part('S', 'cylindrical_shell', { inside_diameter: D, thickness: -1, course_length: COURSE }, 0)],
    placements: {},
    reversed: [],
  };
  assert.throws(() => draw(definition), DrawingError);
});
