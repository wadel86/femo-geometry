// The tubesheet layout: each drilling layout drawn once — face view, section, a detail of the
// pattern — with its drilling data. The fifth fabrication drawing, after the general arrangement,
// the nozzle details, the shell development and the head details (TRESCA 3D, 2026-12-11). The
// figures are worked from the pattern's own definition, not read back from the sheet. The
// dimensions are generic.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../src/definition.ts';
import { DrawingError } from '../src/drawing/sheet.ts';
import { tubesheetLayout, tubesheetsOf } from '../src/drawing/tubesheetLayout.ts';
import { kernel, part } from './fixtures.ts';

const PITCH = 25.4;
const TUBE = 19.05;
const LIMIT = 270;
const LANE = 16;
const sheet = {
  thickness: 50, flange_outside_diameter: 760, tube_pitch: PITCH, tube_outside_diameter: TUBE, tube_thickness: 1.65, tube_limit_radius: LIMIT,
  tube_layout_angle: 30, shell_inside_diameter: 600, shell_thickness: 10, channel_inside_diameter: 600, channel_thickness: 10,
};
const course = (length: number) => ({ inside_diameter: 600, thickness: 10, course_length: length });
const tubeOnly = (c: ComponentDefinition): ComponentDefinition => ({
  ...c,
  dimensions: Object.fromEntries(Object.entries(c.dimensions).filter(([k]) => k.startsWith('tube_') || k.startsWith('pass_'))),
});

function exchanger(rear: Record<string, number> = sheet, bundle = true): AssemblyDefinition {
  return {
    components: [
      part('CH1', 'cylindrical_shell', course(400), 0),
      part('T1', 'fixed_tubesheet', sheet, 1),
      part('S', 'cylindrical_shell', course(3000), 2),
      part('T2', 'fixed_tubesheet', rear, 3),
      part('CH2', 'cylindrical_shell', course(400), 4),
      ...(bundle ? [tubeOnly(part('B', 'tube_bundle', { ...sheet, pass_lane_width: LANE, pass_lane_count: 2 }, 100, 'S'))] : []),
    ],
    placements: bundle ? { B: { anchor: 'shell_side', axialOffset: 1500, azimuth: 0 } } : {},
    reversed: [],
  };
}
const build = (definition: AssemblyDefinition) => new AssemblyBuilder(kernel).build(definition);
const texts = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));

test('two fixed plates drilled alike are one layout, called up as a pair, every hole a tube', () => {
  const definition = exchanger();
  const layouts = tubesheetsOf(definition, build(definition));
  assert.equal(layouts.length, 1);
  const [layout] = layouts;
  assert.deepEqual(layout!.plates.map((p) => p.part.componentId).sort(), ['T1', 'T2']);
  assert.deepEqual(layout!.notes, [], 'the bundle\'s tubes and the plates\' holes coincide');

  // Every hole inside the limit, and on the 30° triangle: its nearest neighbour exactly one pitch away.
  for (const h of layout!.holes) {
    assert.ok(Math.hypot(h[0], h[1]) <= LIMIT + 1e-6);
    const nearest = Math.min(...layout!.holes.filter((q) => q !== h).map((q) => Math.hypot(q[0] - h[0], q[1] - h[1])));
    assert.ok(Math.abs(nearest - PITCH) < 1e-6, `nearest neighbour at ${nearest}`);
  }
  // Two lanes, crossed through the axis, the pass partitions': no hole's edge nearer either line than
  // w_p / 2, so every centre stands at least (w_p + d_t)/2 off it, and some of the pattern is left
  // undrilled.
  assert.equal(layout!.lanes.length, 2);
  const [first, second] = layout!.lanes;
  assert.ok(Math.abs(first!.direction[0] * second!.direction[0] + first!.direction[1] * second!.direction[1]) < 1e-9, 'square to each other');
  for (const lane of layout!.lanes) {
    assert.equal(lane.width, LANE);
    const across = (c: readonly number[]) => Math.abs((c[0]! - lane.through[0]) * -lane.direction[1] + (c[1]! - lane.through[1]) * lane.direction[0]);
    assert.ok(layout!.holes.every((c) => across(c) >= (LANE + TUBE) / 2 - 1e-6));
  }
  assert.ok(layout!.patternCount > layout!.holes.length);
});

test('the sheet gives the drilling data: holes, pitch, layout, OTL = 2·r_o + d_t, ligament p − d', () => {
  const definition = exchanger();
  const model = build(definition);
  const [layout] = tubesheetsOf(definition, model);
  const svg = tubesheetLayout(definition, model, kernel, { title: 'Test exchanger', revision: 'rev', date: '2026-12-11' });
  const words = texts(svg);
  for (const expected of ['TUBESHEET LAYOUT', 'DRILLING DATA', String(layout!.holes.length), '19.05', '25.4', '30° tri.', '559.05', '6.35', `PASS LANE ${LANE}`, 'OTL Ø559.05', 'Ø760', '50 thk']) {
    assert.ok(words.includes(expected), `the sheet shows ${expected}`);
  }
  assert.ok(words.some((w) => w.includes('2 off, drilled as a pair')));
  assert.ok(words.some((w) => w.startsWith('DETAIL A')));
  // A hole of 19.05 must be told from its neighbour on paper: never smaller than 3 mm drawn.
  const scale = Number(/1:(\d+)/.exec(words.find((w) => /^1:\d+$/.test(w))!)![1]);
  assert.ok(TUBE / scale >= 3, `1:${scale}`);
});

test('a plate drilled to another pitch is a layout of its own', () => {
  const definition = exchanger({ ...sheet, tube_pitch: 25 });
  const layouts = tubesheetsOf(definition, build(definition));
  assert.deepEqual(layouts.map((l) => l.plates.map((p) => p.part.componentId)).sort(), [['T1'], ['T2']]);
  // T2's 25 pitch is not the bundle's 25.4: it has no bundle to clear lanes from, and says so.
  const t2 = layouts.find((l) => l.plates[0]!.part.componentId === 'T2')!;
  assert.equal(t2.lanes.length, 0);
  assert.ok(t2.notes.some((n) => n.includes('no tube bundle')));
});

test('without a bundle the whole pattern is drilled, and the sheet says no lane is known', () => {
  const definition = exchanger(sheet, false);
  const [layout] = tubesheetsOf(definition, build(definition));
  assert.equal(layout!.holes.length, layout!.patternCount);
  assert.ok(layout!.notes.some((n) => n.includes('no pass lane known')));
});

test('a vessel with no tubesheet is refused rather than drawn empty', () => {
  const definition: AssemblyDefinition = { components: [part('S', 'cylindrical_shell', course(1000), 0)], placements: {}, reversed: [] };
  assert.throws(() => tubesheetLayout(definition, build(definition), kernel), DrawingError);
});
