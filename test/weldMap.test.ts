// The weld map: every welded joint numbered on a section through the axis, and scheduled with its
// ASME VIII-2 §4.2.2 category. Generic vessels only: the drum on saddles and the fixed exchanger.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import type { AssemblyDefinition } from '../src/definition.ts';
import { weldMap, weldMapOf } from '../src/drawing/weldMap.ts';
import { kernel } from './fixtures.ts';

const load = (name: string): AssemblyDefinition =>
  JSON.parse(readFileSync(new URL(`./fixtures/generic/${name}.json`, import.meta.url), 'utf8'));
const build = (definition: AssemblyDefinition) => new AssemblyBuilder(kernel).build(definition);
const texts = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!);

test('a drum on saddles: two head seams in B, one longitudinal seam in A, and the saddles not categorised', () => {
  const definition = load('drum-on-saddles');
  const map = weldMapOf(definition, build(definition));
  const byType = (type: string) => map.rows.filter((r) => r.type === type);
  assert.deepEqual(byType('Butt, circumferential').map((r) => r.category), ['B', 'B']);
  assert.deepEqual(byType('Butt, longitudinal').map((r) => r.category), ['A']);
  assert.deepEqual(byType('Attachment, fillet').map((r) => r.category), [null, null]);
  // Numbered in order: the run up the axis, then the seams, then what is mounted.
  assert.deepEqual(map.rows.map((r) => r.mark), ['W1', 'W2', 'W3', 'W4', 'W5']);
  assert.ok(map.rows[0]!.at[2] < map.rows[1]!.at[2]);
  assert.equal(map.unwelded, 0);
});

test('a fixed exchanger: tubesheets in C, nozzles in D, the tube ends counted and not categorised', () => {
  const definition = load('fixed-exchanger');
  const map = weldMapOf(definition, build(definition));
  const between = (a: string, b: string) => map.rows.find((r) => r.between[0] === a && r.between[1] === b);
  assert.equal(between('Front tubesheet', 'Shell')?.category, 'C');
  assert.equal(between('Front head', 'Front channel')?.category, 'B');
  const nozzles = map.rows.filter((r) => r.type.startsWith('Nozzle'));
  assert.ok(nozzles.length >= 2 && nozzles.every((r) => r.category === 'D'));
  const tubes = map.rows.filter((r) => r.type.startsWith('Tube to tubesheet'));
  assert.equal(tubes.length, 2);
  assert.ok(tubes.every((r) => r.category === null && r.multiplicity > 1));
  // Each of the three rolled courses has its longitudinal seam.
  assert.equal(map.rows.filter((r) => r.seam).length, 3);
});

test('the sheet balloons every joint and lays a vessel on saddles down', () => {
  for (const [name, horizontal] of [['fixed-exchanger', false], ['fixed-exchanger-on-saddles', true]] as const) {
    const definition = load(name);
    const model = build(definition);
    const svg = weldMap(definition, model, kernel, { title: `Generic ${name}` });
    const words = texts(svg);
    const map = weldMapOf(definition, model);
    for (const row of map.rows) assert.equal(words.filter((t) => t === row.mark).length, 2, `${name}: ${row.mark} once on the view and once in the schedule`);
    assert.ok(words.includes('WELD SCHEDULE') && words.some((t) => t.startsWith('SECTION THROUGH THE VESSEL AXIS')));
    // The axis line runs along the vessel: across the sheet when it lies down, up it when it stands.
    const centre = [...svg.matchAll(/<line x1="([\d.-]+)" y1="([\d.-]+)" x2="([\d.-]+)" y2="([\d.-]+)" class="centre"\/>/g)].map((m) => m.slice(1).map(Number));
    const longest = centre.sort((a, b) => Math.hypot(b[2]! - b[0]!, b[3]! - b[1]!) - Math.hypot(a[2]! - a[0]!, a[3]! - a[1]!))[0]!;
    const across = Math.abs(longest[2]! - longest[0]!) > Math.abs(longest[3]! - longest[1]!);
    assert.equal(across, horizontal, `${name}: the axis lies ${across ? 'across' : 'up'} the sheet`);
  }
});
