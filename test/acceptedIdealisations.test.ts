import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getSolids, importSTEP, unwrap } from 'brepjs';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import { RefusedError, refusalsOf, resolveGeometry, stepOf } from '../src/assembly/resolve.ts';
import type { AssemblyDefinition } from '../src/definition.ts';
import { kernel, part } from './fixtures.ts';

// A small fixed-tubesheet exchanger, every dimension an analysis reads stated: what is left to
// refuse is the plates being drawn as §4.18.6.4.b's equivalent solid plate, and the bellows-free
// run means nothing else is an idealisation.
const SHEET = {
  thickness: 40, flange_outside_diameter: 420, tube_pitch: 25, tube_outside_diameter: 19.05, tube_thickness: 1.65,
  tube_limit_radius: 60, tube_layout_angle: 30, shell_inside_diameter: 400, shell_thickness: 10,
  channel_inside_diameter: 400, channel_thickness: 10,
};
const HEAD = { inside_diameter: 400, head_height: 100, thickness: 10, straight_flange_length: 25 };
const course = (length: number) => ({ inside_diameter: 400, thickness: 10, course_length: length });

const exchanger = (accepted?: AssemblyDefinition['acceptedIdealisations']): AssemblyDefinition => ({
  components: [
    part('HF', 'ellipsoidal_head', HEAD, 0),
    part('CF', 'cylindrical_shell', course(300), 1),
    part('T1', 'fixed_tubesheet', SHEET, 2),
    part('S', 'cylindrical_shell', course(1200), 3),
    part('T2', 'fixed_tubesheet', SHEET, 4),
    part('CR', 'cylindrical_shell', course(300), 5),
    part('HR', 'ellipsoidal_head', HEAD, 6),
  ],
  placements: {},
  reversed: [],
  ...(accepted ? { acceptedIdealisations: accepted } : {}),
});

const analyse = (definition: AssemblyDefinition) => {
  const model = new AssemblyBuilder(kernel).build(definition);
  return { model, refusals: refusalsOf(definition, model, 'analysis') };
};

test('a tubesheet drawn as its equivalent solid plate is refused under analysis until the plate is accepted', () => {
  const plain = analyse(exchanger());
  assert.deepEqual([...new Set(plain.refusals.map((r) => r.componentId))].sort(), ['T1', 'T2']);
  assert.ok(plain.refusals.every((r) => r.reason === 'represented'));
  // Each says what would lift it, so a screen can offer the choice rather than a dimension.
  assert.ok(
    plain.refusals.every(
      (r) => r.acceptable?.idealisation === 'equivalent_solid_plate' && r.acceptable.basis === '§4.18.6.4.b; §5.8 → Annex 5.E'
    )
  );

  // Accepted on one plate only: the other is still refused — the choice is per part, never a default.
  const one = analyse(exchanger({ T1: ['equivalent_solid_plate'] }));
  assert.deepEqual([...new Set(one.refusals.map((r) => r.componentId))], ['T2']);

  const both = exchanger({ T1: ['equivalent_solid_plate'], T2: ['equivalent_solid_plate'] });
  const { model, refusals } = analyse(both);
  assert.deepEqual(refusals, []);
  const resolved = resolveGeometry(both, model, kernel, { mode: 'analysis' });
  assert.equal(resolved.ready, true);
  const plate = resolved.parts.find((p) => p.componentId === 'T1')!.idealisations[0];
  assert.equal(plate.accepted, true);
  assert.equal(plate.basis, '§4.18.6.4.b; §5.8 → Annex 5.E');
  // What the mesh needs to give the plate its E* and ν*, and the bundle its foundation.
  assert.equal(plate.data.ligamentEfficiency, (25 - 19.05) / 25);
  assert.equal(plate.data.tubeOutsideDiameter, 19.05);
  assert.equal(plate.data.tubeThickness, 1.65);
});

test('an accepted plate is exported without the tube stubs that stood in for its bundle', async () => {
  const both = exchanger({ T1: ['equivalent_solid_plate'], T2: ['equivalent_solid_plate'] });
  const model = new AssemblyBuilder(kernel).build(both);
  const solids = async (mode: 'display' | 'analysis') =>
    getSolids(unwrap(await importSTEP(new Blob([stepOf(both, model, kernel, mode)])))).length;
  const tubesheet = model.parts.find((p) => p.componentId === 'T1')!;
  const stubs = 1 + (tubesheet.copies?.[1]?.length ?? 0);
  assert.ok(stubs > 1);
  // The stubs on each plate on screen, and none under analysis.
  assert.equal((await solids('display')) - (await solids('analysis')), 2 * stubs);
});

test('an unstated shell or channel wall at the plate is an assumption the analysis asks for, accepted plate or not', () => {
  const { channel_thickness: _channel, shell_thickness: _shell, ...bare } = SHEET;
  const accepted = exchanger({ T1: ['equivalent_solid_plate'], T2: ['equivalent_solid_plate'] });
  const definition: AssemblyDefinition = {
    ...accepted,
    components: accepted.components.map((c) => (c.id === 'T1' ? part('T1', 'fixed_tubesheet', bare, 2) : c)),
  };
  const { refusals } = analyse(definition);
  const onT1 = refusals.filter((r) => r.componentId === 'T1');
  // Asked as dimensions, not offered as a choice: the plate's acceptance does not cover them.
  assert.deepEqual(onT1.filter((r) => r.reason === 'assumed').map((r) => r.symbol).sort(), ['channel_thickness', 'shell_thickness']);
  assert.ok(onT1.every((r) => r.acceptable === undefined));
});

test('an idealisation with no basis in the Code stays refused whatever is declared', () => {
  const declared = exchanger({ T1: ['equivalent_solid_plate', 'plies_as_one_wall'], S: ['plies_as_one_wall'] });
  const { model, refusals } = analyse(declared);
  assert.deepEqual([...new Set(refusals.map((r) => r.componentId))], ['T2']);
  // A declaration naming no idealisation the part has changes nothing.
  assert.throws(() => stepOf(exchanger({ S: ['equivalent_solid_plate'] }), model, kernel, 'analysis'), RefusedError);
});
