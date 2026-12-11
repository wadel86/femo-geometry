// The support details: one detail per support design, cut through the plane that shows its
// profile, with its overall sizes measured and its stated sizes listed. Generic vessels only: the
// drum on saddles and the catalogue's own specimens.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import { DRAFT_ENTRIES } from '../src/catalogue/draftEntries.ts';
import type { AssemblyDefinition } from '../src/definition.ts';
import { DrawingError, LEFT_MARGIN } from '../src/drawing/sheet.ts';
import { supportDetails, supportGroupsOf } from '../src/drawing/supportDetails.ts';
import { kernel, referenceVessel } from './fixtures.ts';

const load = (name: string): AssemblyDefinition =>
  JSON.parse(readFileSync(new URL(`./fixtures/generic/${name}.json`, import.meta.url), 'utf8'));
const specimen = (id: string) => DRAFT_ENTRIES.find((e) => e.id === id)!.specimen!;
const build = (definition: AssemblyDefinition) => new AssemblyBuilder(kernel).build(definition);
const texts = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!);

test('a pair of identical saddles is one detail, 2 off, cut across the vessel axis', () => {
  const definition = load('drum-on-saddles');
  const model = build(definition);
  const groups = supportGroupsOf(definition, model);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.marks.length, 2);

  const svg = supportDetails(definition, model, kernel, { title: 'Generic drum' });
  const words = texts(svg);
  assert.ok(words.some((t) => /^DETAIL .+ — SADDLE, 2 off$/.test(t)), words.join(' | '));
  assert.ok(words.some((t) => t.startsWith('SECTION ACROSS THE VESSEL AXIS')));
  assert.ok(words.includes('Saddle angle 120°'));
  assert.ok(words.includes('Saddle height 250'));
  // Two parts are hatched — the saddle and the shell it carries — and the saddle's far half is drawn.
  assert.ok((svg.match(/fill="url\(#s0-\d\)"/g) ?? []).length >= 2, 'the saddle and its shell are both cut');
  assert.match(svg, /class="visible"/);
  // The centre height from the base to the vessel axis: the shell's outside radius (612), the wear
  // plate (12) and the saddle's stated height (250) under it — measured, so it checks the build.
  const centre = words.find((t) => t.endsWith(' to axis'));
  assert.ok(centre, 'the base-to-axis height is dimensioned');
  const height = Number(centre.split(' ')[0]);
  assert.ok(height >= 612 + 250 && height <= 612 + 12 + 250 + 30, `centre height ${height}`);
  // The overall width is the saddle's own, at most the shell's outside diameter.
  const dims = words.filter((t) => /^\d+$/.test(t)).map(Number);
  assert.ok(dims.some((d) => d > 500 && d <= 1224 + 30), `an overall width across the shell: ${dims.join(', ')}`);
});

test('two saddles that differ are two details', () => {
  const definition = load('drum-on-saddles');
  const changed: AssemblyDefinition = {
    ...definition,
    components: definition.components.map((c) => (c.id === 'SB' ? { ...c, dimensions: { ...c.dimensions, saddle_width: 300 } } : c)),
  };
  const model = build(changed);
  assert.equal(supportGroupsOf(changed, model).length, 2);
  const svg = supportDetails(changed, model, kernel);
  assert.equal(texts(svg).filter((t) => t.startsWith('DETAIL ')).length, 2);
});

test('a skirt, a leg and a lug are cut through the vessel axis, upright', () => {
  for (const id of ['skirt_support', 'leg_support', 'lug_support']) {
    const definition = specimen(id);
    const svg = supportDetails(definition, build(definition), kernel);
    const words = texts(svg);
    assert.ok(words.some((t) => t.startsWith('SECTION THROUGH THE VESSEL AXIS')), `${id}: ${words.join(' | ')}`);
    assert.ok(words.some((t) => t.startsWith('DETAIL ')), id);
    assert.match(svg, /fill="url\(#s0-0\)"/, `${id}: the support's own cut is hatched`);
    // A leg of a set the plane does not reach is drawn beyond it, not reported as a failed cut.
    assert.ok(!words.some((t) => t.includes('could not be found')), `${id}: ${words.filter((t) => t.includes('could not')).join(' | ')}`);
    // The set of legs under a head is one part, its legs counted in the title.
    if (id === 'leg_support') assert.ok(words.some((t) => /^DETAIL .+ — 3 LEGS$/.test(t)), words.join(' | '));
    // Every line stays on the sheet: a chain line for an axis the view does not reach is not drawn.
    // (Drawn lines carry a class; a hatch pattern's tile line lives in its own space at x 0.)
    for (const m of svg.matchAll(/<line x1="([-\d.]+)" y1="[-\d.]+" x2="([-\d.]+)" y2="[-\d.]+" class=/g)) {
      assert.ok(Number(m[1]) >= LEFT_MARGIN && Number(m[2]) >= LEFT_MARGIN, `${id}: a line outside the frame at x ${m[1]}`);
    }
  }
});

test('a vessel with no support has no support details', () => {
  const definition = referenceVessel(1000);
  assert.throws(() => supportDetails(definition, build(definition), kernel), DrawingError);
});
