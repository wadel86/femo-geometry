// STEP import: a vessel read back from the solids of a STEP file (TRESCA 3D, 2026-12-05). Each test
// builds a vessel, writes its STEP, reads it back and compares the definition read with the one it
// was built from, part by part: the run in order, the nozzles as a set — a file carries no ids, so
// what is compared is what each part IS and where it sits. The dimensions are generic.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import { stepOf } from '../src/assembly/resolve.ts';
import type { AssemblyDefinition, ComponentDefinition, Placement } from '../src/definition.ts';
import { ImportError, importVessel, measuredInto, recogniseVessel, type Recognition } from '../src/import/recognise.ts';
import type { Solid } from '../src/kernel/GeometryKernel.ts';
import { derivePorts } from '../src/ports/ports.ts';
import { deriveZones } from '../src/ports/zones.ts';
import { kernel, part } from './fixtures.ts';

const builder = new AssemblyBuilder(kernel);
const solidsOf = (definition: AssemblyDefinition): Solid[] =>
  kernel.importStep(stepOf(definition, builder.build(definition), kernel, 'display'));
const fileOf = (solids: readonly Solid[]) => kernel.exportStep([{ name: 'vessel', solids }]);

/** A column: an ellipsoidal head, a course, a cone, a narrower course, a second ellipsoidal head. */
const column: AssemblyDefinition = {
  components: [
    part('H1', 'ellipsoidal_head', { inside_diameter: 1600, head_height: 400, thickness: 14, straight_flange_length: 40 }, 0),
    part('S1', 'cylindrical_shell', { inside_diameter: 1600, thickness: 14, course_length: 2000 }, 1),
    part('C1', 'conical_shell', { inside_diameter: 1600, small_end_diameter: 1000, half_apex_angle: 30, thickness: 14 }, 2),
    part('S2', 'cylindrical_shell', { inside_diameter: 1000, thickness: 10, course_length: 1600 }, 3),
    part('H2', 'ellipsoidal_head', { inside_diameter: 1000, head_height: 250, thickness: 10, straight_flange_length: 40 }, 4),
    part('N1', 'radial_nozzle', { nozzle_inside_diameter: 250, nozzle_thickness: 10, nozzle_outward_projection: 220, pad_width: 100, pad_thickness: 14 }, 10, 'S1'),
    part('N2', 'hillside_nozzle', { nozzle_inside_diameter: 120, nozzle_thickness: 8, nozzle_outward_projection: 180, nozzle_offset: 250 }, 11, 'S2'),
    part('N3', 'radial_nozzle', { nozzle_inside_diameter: 80, nozzle_thickness: 6, nozzle_outward_projection: 180 }, 12, 'C1'),
    part('N4', 'radial_nozzle', { nozzle_inside_diameter: 120, nozzle_thickness: 8, nozzle_outward_projection: 180 }, 13, 'H2'),
    part('N5', 'radial_nozzle', { nozzle_inside_diameter: 150, nozzle_thickness: 8, nozzle_outward_projection: 180 }, 14, 'H2'),
    part('N6', 'radial_nozzle', { nozzle_inside_diameter: 60, nozzle_thickness: 6, nozzle_outward_projection: 160 }, 15, 'H1'),
  ],
  placements: {
    N1: { anchor: 'shell_side', axialOffset: 700, azimuth: 0 },
    N2: { anchor: 'shell_side', axialOffset: 900, azimuth: 200 },
    N3: { anchor: 'shell_side', axialOffset: 200, azimuth: 45 },
    N4: { anchor: 'head_normal', axialOffset: 320, azimuth: 30 },
    N5: { anchor: 'head_crown', axialOffset: 0, azimuth: 0 },
    N6: { anchor: 'head_crown', axialOffset: 500, azimuth: 270 },
  },
  reversed: [],
};

/** Everything else: a torispherical and a hemispherical head, a cone small end down, §4.5's other geometries. */
const mixed: AssemblyDefinition = {
  components: [
    part('H1', 'torispherical_head', { inside_diameter: 1200, crown_radius: 1200, knuckle_radius: 120, thickness: 14, straight_flange_length: 40 }, 0),
    part('S1', 'cylindrical_shell', { inside_diameter: 1200, thickness: 14, course_length: 1500 }, 1),
    part('C1', 'conical_shell', { inside_diameter: 1800, small_end_diameter: 1200, half_apex_angle: 25, thickness: 18 }, 2),
    part('S2', 'cylindrical_shell', { inside_diameter: 1800, thickness: 18, course_length: 1800 }, 3),
    part('H2', 'hemispherical_head', { inside_diameter: 1800, thickness: 10, straight_flange_length: 0 }, 4),
    part('A1', 'angled_nozzle', { nozzle_inside_diameter: 100, nozzle_thickness: 8, nozzle_outward_projection: 220, nozzle_angle: 60 }, 10, 'S2'),
    part('P1', 'perpendicular_nozzle', { nozzle_inside_diameter: 80, nozzle_thickness: 6, nozzle_outward_projection: 250 }, 11, 'C1'),
    part('X1', 'axial_nozzle', { nozzle_inside_diameter: 60, nozzle_thickness: 6, nozzle_outward_projection: 180 }, 12, 'C1'),
    part('R1', 'radial_nozzle', { nozzle_inside_diameter: 150, nozzle_thickness: 10, nozzle_outward_projection: 200, nozzle_inward_projection: 60 }, 13, 'S1'),
    part('T1', 'radial_nozzle', { nozzle_inside_diameter: 100, nozzle_thickness: 8, nozzle_outward_projection: 200 }, 14, 'H1'),
    part('T2', 'radial_nozzle', { nozzle_inside_diameter: 120, nozzle_thickness: 8, nozzle_outward_projection: 200 }, 15, 'H2'),
  ],
  placements: {
    A1: { anchor: 'shell_side', axialOffset: 900, azimuth: 60 },
    P1: { anchor: 'shell_side', axialOffset: 200, azimuth: 150 },
    X1: { anchor: 'shell_side', axialOffset: 350, azimuth: 300 },
    R1: { anchor: 'shell_side', axialOffset: 700, azimuth: 90 },
    T1: { anchor: 'head_normal', axialOffset: 450, azimuth: 210 },
    T2: { anchor: 'head_crown', axialOffset: 400, azimuth: 15 },
  },
  reversed: ['C1'],
};

const run = (d: AssemblyDefinition) => d.components.filter((c) => c.hostId === null).sort((a, b) => a.position - b.position);
const mounted = (d: AssemblyDefinition) => d.components.filter((c) => c.hostId !== null);

/** A nozzle as it is: its kind, its host's place in the run, its anchor, its placement, its dimensions. */
function nozzleKey(d: AssemblyDefinition, c: ComponentDefinition, turn = 0): string {
  const host = run(d).findIndex((h) => h.id === c.hostId);
  const p: Placement = d.placements[c.id]!;
  const azimuth = p.anchor === 'head_crown' && p.axialOffset === 0 ? 0 : (((p.azimuth + turn) % 360) + 360) % 360;
  const dims = Object.entries(c.dimensions).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([c.kind, host, p.anchor, p.axialOffset, Math.round(azimuth * 1000) / 1000, dims]);
}

/** The definition read is the definition built: the run in order, the nozzles as a set. */
function assertSameVessel(read: Recognition, built: AssemblyDefinition, turn = 0) {
  const got = read.definition;
  assert.deepEqual(
    run(got).map((c) => [c.kind, c.dimensions]),
    run(built).map((c) => [c.kind, c.dimensions])
  );
  const reversedAt = (d: AssemblyDefinition) => run(d).flatMap((c, i) => (d.reversed.includes(c.id) ? [i] : []));
  assert.deepEqual(reversedAt(got), reversedAt(built));
  assert.deepEqual(
    mounted(got).map((c) => nozzleKey(got, c)).sort(),
    mounted(built).map((c) => nozzleKey(built, c, turn)).sort()
  );
}

test('a column read back from its STEP file is the column it was built from: heads, courses, cone, five nozzles and a pad', () => {
  const read = importVessel(kernel, fileOf(solidsOf(column)));
  assertSameVessel(read, column);
  assert.deepEqual(read.notRead, []);
  // Read in the file's own frame: up its Z, azimuth 0 along its X.
  assert.deepEqual(read.frame.axis.map((x) => Math.round(x * 1e9) / 1e9 + 0), [0, 0, 1]);
  const head = read.read.find((r) => r.kind === 'ellipsoidal_head')!;
  assert.match(head.evidence, /half ellipse 800 by 400 \(2:1\), 14 thick, straight flange 40/);
});

test('a torisphere, a hemisphere, a cone small end down, and an angled, a perpendicular, an axial and an inward-projecting nozzle', () => {
  const read = importVessel(kernel, fileOf(solidsOf(mixed)));
  assertSameVessel(read, mixed);
  assert.match(read.read.find((r) => r.kind === 'torispherical_head')!.evidence, /crown R 1200 and knuckle r 120/);
});

test('a vessel lying along X and moved off the origin reads the same, its azimuths turned with its frame', () => {
  const lying = solidsOf(mixed).map((s) => kernel.translate(kernel.rotate(s, 90, [0, 1, 0]), [500, -300, 2000]));
  const read = importVessel(kernel, fileOf(lying));
  assert.deepEqual(read.frame.axis.map((x) => Math.round(x * 1e9) / 1e9 + 0), [1, 0, 0]);
  // Turned a quarter about Y, the file's X is the vessel's −Z and azimuth 0 is now along the file's Y.
  assertSameVessel(read, mixed, -90);
});

test('one fused body reads as the parts it was fused from: the edges where they met survive the fuse', () => {
  const [first, ...rest] = solidsOf(mixed);
  const fused = rest.reduce((body, s) => kernel.fuse(body, s), first!);
  const read = importVessel(kernel, fileOf([fused]));
  assertSameVessel(read, mixed);
  assert.match(read.read.find((r) => r.kind === 'torispherical_head')!.evidence, /one fused body/);
});

test('a solid that is no part of the vessel is reported, not read', () => {
  const block = kernel.extrude(
    { start: [3000, 0], steps: [{ kind: 'line', to: [3200, 0] }, { kind: 'line', to: [3200, 200] }, { kind: 'line', to: [3000, 200] }, { kind: 'line', to: [3000, 0] }] },
    0,
    300
  );
  const solids = [...solidsOf(column), block];
  const read = recogniseVessel(kernel, solids);
  assertSameVessel(read, column);
  assert.deepEqual(read.notRead.map((n) => n.solids), [[solids.length - 1]]);
  assert.match(read.notRead[0]!.why, /only plane faces/);
});

test('what is read builds: every part of the definition read is drawn', () => {
  const read = importVessel(kernel, fileOf(solidsOf(mixed)));
  const model = builder.build(read.definition);
  assert.deepEqual(
    model.parts.filter((p) => p.status !== 'drawn').map((p) => `${p.componentId}: ${p.status}`),
    []
  );
});

/** A vessel hung on four lugs, with a relief device on its top head: generic dimensions. */
const LUG_AZIMUTHS = [30, 120, 210, 300];
const lug = (id: string, azimuth: number) =>
  part(
    id,
    'lug_support',
    {
      support_lug_height: 300,
      support_lug_projection: 220,
      support_lug_gusset_spacing: 160,
      support_lug_gusset_thickness: 14,
      support_lug_base_plate_thickness: 20,
    },
    20 + azimuth,
    'S1'
  );
const onLugs: AssemblyDefinition = {
  components: [
    part('H1', 'ellipsoidal_head', { inside_diameter: 1200, head_height: 300, thickness: 12, straight_flange_length: 40 }, 0),
    part('S1', 'cylindrical_shell', { inside_diameter: 1200, thickness: 12, course_length: 2400 }, 1),
    part('H2', 'ellipsoidal_head', { inside_diameter: 1200, head_height: 300, thickness: 12, straight_flange_length: 40 }, 2),
    ...LUG_AZIMUTHS.map((azimuth, i) => lug(`L${i + 1}`, azimuth)),
    part('N1', 'radial_nozzle', { nozzle_inside_diameter: 150, nozzle_thickness: 11, nozzle_outward_projection: 220 }, 10, 'S1'),
    part('N2', 'radial_nozzle', { nozzle_inside_diameter: 100, nozzle_thickness: 8, nozzle_outward_projection: 220 }, 11, 'S1'),
    part('N3', 'radial_nozzle', { nozzle_inside_diameter: 80, nozzle_thickness: 7, nozzle_outward_projection: 200 }, 12, 'H1'),
    part('PRV1', 'pressure_relief_device', { set_pressure: 1 }, 13, 'H2'),
  ],
  placements: {
    ...Object.fromEntries(LUG_AZIMUTHS.map((azimuth, i) => [`L${i + 1}`, { anchor: 'shell_side', axialOffset: 1600, azimuth }])),
    N1: { anchor: 'shell_side', axialOffset: 2100, azimuth: 0 },
    N2: { anchor: 'shell_side', axialOffset: 500, azimuth: 180 },
    N3: { anchor: 'head_crown', axialOffset: 0, azimuth: 0 },
    PRV1: { anchor: 'head_crown', axialOffset: 350, azimuth: 90 },
  },
  reversed: [],
};
/** What a file can say of it: everything but the relief device, whose set pressure no surface carries. */
const onLugsReadable: AssemblyDefinition = {
  ...onLugs,
  components: onLugs.components.filter((c) => c.kind !== 'pressure_relief_device'),
};

test('a vessel on lugs reads its lugs back — gussets, spacing, projection, base plate, where each stands — and says what the relief device is', () => {
  const read = importVessel(kernel, fileOf(solidsOf(onLugs)));
  assertSameVessel(read, onLugsReadable);
  const lugs = read.read.filter((r) => r.kind === 'lug_support');
  assert.equal(lugs.length, 4);
  assert.match(lugs[0]!.evidence, /two gussets 14 thick 160 apart, 300 tall, 220 out from S1, on a base plate 20 thick/);
  // The relief device is one fitting, however many solids and axes it is drawn with — never two broken necks.
  assert.equal(read.notRead.length, 1);
  assert.equal(read.notRead[0]!.solids.length, 5);
  assert.match(read.notRead[0]!.what, /a fitting with no bore/);
  assert.match(read.notRead[0]!.why, /a valve, a relief device or an instrument/);
});

test('a lug made as one welded solid reads as the same lug as one made of three plates', () => {
  const solids = solidsOf(onLugs);
  const isLugOf = (azimuth: number) => (s: Solid) => {
    const { min, max } = kernel.bounds(s);
    const [x, y] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
    const off = Math.abs(((Math.atan2(y, x) * 180) / Math.PI - azimuth + 540) % 360 - 180);
    return Math.hypot(x, y) > 612 && off < 10;
  };
  const welded = LUG_AZIMUTHS.map((azimuth) => solids.filter(isLugOf(azimuth)));
  assert.deepEqual(welded.map((plates) => plates.length), [3, 3, 3, 3]);
  const rest = solids.filter((s) => !welded.flat().includes(s));
  const fused = welded.map(([first, ...others]) => others.reduce((body, s) => kernel.fuse(body, s), first!));
  const read = recogniseVessel(kernel, [...rest, ...fused]);
  assertSameVessel(read, onLugsReadable);
});

test('a lug read is given the distance §4.15.5.5 needs, measured off the vessel read as the layout measures it', () => {
  const read = measuredInto(importVessel(kernel, fileOf(solidsOf(onLugs))), builder);
  const built = builder.build(onLugsReadable);
  const { ports, joints } = derivePorts(onLugsReadable, built);
  const expected = deriveZones(onLugsReadable, built, ports, joints).measured;
  const distances = (d: AssemblyDefinition) =>
    d.components.filter((c) => c.kind === 'lug_support').map((c) => Math.round(c.dimensions.support_to_discontinuity! * 10) / 10).sort();
  const want = LUG_AZIMUTHS.map((_, i) => Math.round(expected[`L${i + 1}`]!.support_to_discontinuity!.value * 10) / 10).sort();
  assert.deepEqual(distances(read.definition), want);
  assert.ok(want.every((d) => d > 0));
  assert.match(read.read.find((r) => r.kind === 'lug_support')!.evidence, /to the nearest discontinuity, measured off the vessel read/);
  // Nothing else is touched: the nozzles carry exactly what was read.
  assert.deepEqual(
    read.definition.components.filter((c) => c.kind === 'radial_nozzle'),
    importVessel(kernel, fileOf(solidsOf(onLugs))).definition.components.filter((c) => c.kind === 'radial_nozzle')
  );
});

test('a file with no surface of revolution, or with no cavity, is refused with the reason', () => {
  const block = kernel.extrude({ start: [0, 0], steps: [{ kind: 'line', to: [100, 0] }, { kind: 'line', to: [100, 100] }, { kind: 'line', to: [0, 0] }] }, 0, 50);
  assert.throws(() => recogniseVessel(kernel, [block]), (e: unknown) => e instanceof ImportError && /surfaces of revolution/.test((e as Error).message));
  assert.throws(() => recogniseVessel(kernel, []), (e: unknown) => e instanceof ImportError && /no solid/.test((e as Error).message));
  // A solid bar of revolution: an axis, and nothing facing in.
  const bar = kernel.revolve({ start: [0, 0], steps: [{ kind: 'line', to: [100, 0] }, { kind: 'line', to: [100, 500] }, { kind: 'line', to: [0, 500] }, { kind: 'line', to: [0, 0] }] });
  assert.throws(() => recogniseVessel(kernel, [bar]), (e: unknown) => e instanceof ImportError && /no cavity/.test((e as Error).message));
});
