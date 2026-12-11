import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { getSolids, importSTEP, unwrap } from 'brepjs';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import { refusalsOf, resolveGeometry, stepOf } from '../src/assembly/resolve.ts';
import type { AssemblyDefinition } from '../src/definition.ts';
import { kernel } from './fixtures.ts';

// The generic exchangers and the drum on saddles in test/fixtures/generic: every number invented
// and round, for any reader that needs a whole vessel to work on. What they promise is pinned here.
const load = (name: string): AssemblyDefinition =>
  JSON.parse(readFileSync(new URL(`./fixtures/generic/${name}.json`, import.meta.url), 'utf8'));

// What a structural model leaves out: the bundle and baffles are idealised away and carried by the
// tubesheet's data, the pass partition is drawn on one weld line where it has two.
const NOT_STRUCTURAL = new Set(['tube_bundle', 'segmental_baffles', 'pass_partition_plate']);
const structural = (definition: AssemblyDefinition): AssemblyDefinition => {
  const kept = definition.components.filter((c) => !NOT_STRUCTURAL.has(c.kind));
  const ids = new Set(kept.map((c) => c.id));
  return {
    ...definition,
    components: kept,
    placements: Object.fromEntries(Object.entries(definition.placements).filter(([id]) => ids.has(id))),
  };
};
const analyse = (definition: AssemblyDefinition) => {
  const model = new AssemblyBuilder(kernel).build(definition);
  return { model, refusals: refusalsOf(definition, model, 'analysis') };
};

const ALL = ['fixed-exchanger-accepted', 'fixed-exchanger', 'fixed-exchanger-on-saddles', 'u-tube-exchanger-accepted', 'drum-on-saddles'];

test('every generic fixture draws every part, with no layout issue', () => {
  for (const name of ALL) {
    const definition = load(name);
    const model = new AssemblyBuilder(kernel).build(definition);
    assert.deepEqual(model.parts.filter((p) => p.status !== 'drawn').map((p) => p.componentId), [], name);
    const resolved = resolveGeometry(definition, model, kernel, { mode: 'display' });
    assert.deepEqual([resolved.issues, resolved.errors], [[], []], name);
  }
});

test('whole, an exchanger is refused under analysis only for the parts a structural model leaves out', () => {
  for (const name of ['fixed-exchanger-accepted', 'fixed-exchanger-on-saddles', 'u-tube-exchanger-accepted']) {
    const definition = load(name);
    const { refusals } = analyse(definition);
    const kinds = new Set(refusals.map((r) => definition.components.find((c) => c.id === r.componentId)!.kind));
    assert.deepEqual([...kinds].sort(), [...NOT_STRUCTURAL].sort(), name);
    assert.ok(refusals.every((r) => r.reason === 'represented'), name);
  }
});

test('its structural model is ready when the plates are accepted, and refused by name when they are not', () => {
  for (const name of ['fixed-exchanger-accepted', 'fixed-exchanger-on-saddles', 'u-tube-exchanger-accepted']) {
    const definition = structural(load(name));
    const { model, refusals } = analyse(definition);
    assert.deepEqual(refusals, [], name);
    assert.equal(resolveGeometry(definition, model, kernel, { mode: 'analysis' }).ready, true, name);
  }

  const { refusals } = analyse(structural(load('fixed-exchanger')));
  assert.deepEqual([...new Set(refusals.map((r) => r.componentId))].sort(), ['T1', 'T2']);
  assert.ok(refusals.every((r) => r.acceptable?.idealisation === 'equivalent_solid_plate'));
});

test("an accepted plate carries its perforated zone as data, and its STEP is the plate alone", async () => {
  const definition = structural(load('fixed-exchanger-accepted'));
  const model = new AssemblyBuilder(kernel).build(definition);
  const resolved = resolveGeometry(definition, model, kernel, { mode: 'analysis' });
  for (const id of ['T1', 'T2']) {
    const [plate] = resolved.parts.find((p) => p.componentId === id)!.idealisations;
    assert.equal(plate.accepted, true);
    // The outermost tube's centre and the hole: the zone's edge is limitRadius + holeDiameter / 2.
    assert.equal(plate.data.limitRadius, 270);
    assert.equal(plate.data.holeDiameter, 19.05);
    assert.equal(plate.data.pattern, 'triangular');
  }
  const solids = async (mode: 'display' | 'analysis') =>
    getSolids(unwrap(await importSTEP(new Blob([stepOf(definition, model, kernel, mode)])))).length;
  const stubs = (id: string) => 1 + (model.parts.find((p) => p.componentId === id)!.copies?.[1]?.length ?? 0);
  assert.equal((await solids('display')) - (await solids('analysis')), stubs('T1') + stubs('T2'));
});

test('a saddle names the plane it rests on, where a horizontal vessel is held', () => {
  for (const name of ['drum-on-saddles', 'fixed-exchanger-on-saddles']) {
    const definition = load(name);
    const model = new AssemblyBuilder(kernel).build(definition);
    const resolved = resolveGeometry(definition, model, kernel, { mode: 'display' });
    for (const saddle of resolved.parts.filter((p) => p.kind === 'saddle_support')) {
      const bases = saddle.faces.filter((f) => f.role === 'Saddle base');
      assert.equal(bases.length, 1, `${name} ${saddle.componentId}`);
      // Under the shell at azimuth 180: the base is the face furthest out along −x.
      assert.ok(saddle.faces.every((f) => f.center[0] >= bases[0].center[0] - 1e-6));
    }
  }
  // Nothing on the drum is an idealisation, so it is ready for analysis as it stands.
  assert.deepEqual(analyse(load('drum-on-saddles')).refusals, []);
});

const EXCHANGERS = ['fixed-exchanger-accepted', 'fixed-exchanger', 'fixed-exchanger-on-saddles', 'u-tube-exchanger-accepted'];

test("every tubesheet turns its shell side to the shell, and names both its faces", () => {
  for (const name of EXCHANGERS) {
    const definition = load(name);
    const model = new AssemblyBuilder(kernel).build(definition);
    const resolved = resolveGeometry(definition, model, kernel, { mode: 'display' });
    for (const plate of resolved.parts.filter((p) => p.kind.endsWith('_tubesheet'))) {
      // The plate's `lower` port is its shell side: welded to the shell course, never a channel.
      const shellSide = resolved.joints.find((j) => j.kind === 'butt_weld' && j.ports.includes(`lower@${plate.componentId}`));
      assert.ok(shellSide?.ports.some((p) => p.endsWith('@S')), `${name} ${plate.componentId}: ${shellSide?.id}`);
      const roles = plate.faces.map((f) => f.role);
      for (const role of ['Tubesheet face, shell side', 'Tubesheet face, tube side', 'Rim']) {
        assert.equal(roles.filter((r) => r === role).length, 1, `${name} ${plate.componentId} ${role}`);
      }
      assert.ok(!roles.includes('Inside surface'), `${name} ${plate.componentId}: its rim is not the vessel's inside`);
    }
  }
});

test('a bundle ends in every tubesheet of its exchanger, wherever the run lists it', () => {
  for (const name of EXCHANGERS) {
    const definition = load(name);
    const model = new AssemblyBuilder(kernel).build(definition);
    const resolved = resolveGeometry(definition, model, kernel, { mode: 'display' });
    const plates = definition.components.filter((c) => c.kind.endsWith('_tubesheet')).map((c) => c.id).sort();
    const joined = resolved.joints
      .filter((j) => j.kind === 'tube_to_tubesheet')
      .map((j) => j.ports.find((p) => p.startsWith('tube-holes:'))!.split('@')[1])
      .sort();
    // The U-tube plate is below its shell in the run and its tubes are shorter than the shell: they
    // stand from that plate, not from the shell head's end.
    assert.deepEqual(joined, plates, name);
  }
});
