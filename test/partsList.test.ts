// The parts list: the run up the axis then what is mounted on it, masses from exact volumes, and an
// empty mass that says when it is only a lower bound. Generic dimensions.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AssemblyBuilder } from '../src/assembly/buildAssembly.ts';
import type { AssemblyDefinition } from '../src/definition.ts';
import { partsList, partsListOf } from '../src/drawing/partsList.ts';
import { DrawingError } from '../src/drawing/sheet.ts';
import { kernel, part, shellSide } from './fixtures.ts';

const close = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected} ± ${tolerance}`);

const named = (id: string, name: string, kind: string, dimensions: Record<string, number>, position: number) => ({
  ...part(id, kind, dimensions, position),
  name,
});

const vessel = (density?: number): AssemblyDefinition => ({
  components: [
    named('H1', 'H1 Bottom head', 'ellipsoidal_head', { inside_diameter: 1000, head_height: 250, thickness: 10, straight_flange_length: 40 }, 0),
    named('S1', 'S1 Shell', 'cylindrical_shell', { inside_diameter: 1000, thickness: 10, course_length: 1500, ...(density ? { mass_density: density } : {}) }, 1),
    // S1 meets equal walls at both ends, so nothing is tapered off it and it is a plain annulus.
    named('S2', 'S2 Shell', 'cylindrical_shell', { inside_diameter: 1000, thickness: 10, course_length: 1200 }, 2),
    named('H2', 'H2 Top head', 'ellipsoidal_head', { inside_diameter: 1000, head_height: 250, thickness: 8, straight_flange_length: 40 }, 3),
    { ...named('N1', 'N1 Inlet', 'radial_nozzle', { nozzle_inside_diameter: 150, nozzle_thickness: 7.1, nozzle_outward_projection: 200 }, 0), hostId: 'S2' },
  ],
  placements: { N1: shellSide(600, 90) },
  reversed: [],
});
const build = (definition: AssemblyDefinition) => new AssemblyBuilder(kernel).build(definition);

test('lists the run up the axis, then what is mounted, each mass the exact volume times its density', () => {
  const definition = vessel(7900);
  const model = build(definition);
  const steel = { grade: 'SA-516-70', density: 7850 };
  const list = partsListOf(definition, model, kernel, { materials: { H1: steel, S2: steel, H2: steel, N1: { grade: 'SA-106-B', density: 7850 } } });

  assert.deepEqual(list.rows.map((r) => r.mark), ['H1', 'S1', 'S2', 'H2', 'N1']);
  assert.deepEqual(list.rows.map((r) => r.item), [1, 2, 3, 4, 5]);
  const [h1, s1, s2, , n1] = list.rows;

  // A plain course: the annulus times its length, to the kernel's precision.
  const annulus = Math.PI * (510 ** 2 - 500 ** 2) * 1500;
  close(s1!.volume, annulus, 1e-6 * annulus);
  // Its own density wins over any grade; the course with the hole weighs less than its annulus.
  assert.deepEqual(s1!.density, { value: 7900, source: 'part' });
  close(s1!.mass!, (annulus * 7900) / 1e9, 1e-3);
  assert.equal(s2!.density?.source, 'grade');
  assert.ok(s2!.volume < Math.PI * (510 ** 2 - 500 ** 2) * 1200, 'the opening is cut out of the course');

  assert.equal(s1!.stock, `PL 10 × ${Math.round(Math.PI * 1010)} × 1500`);
  assert.equal(n1!.stock, 'Pipe Ø164.2 × 7.1');
  assert.equal(n1!.grade, 'SA-106-B');
  assert.equal(n1!.thickness, 7.1);
  assert.match(h1!.stock, /^Env\. \d+ × \d+ × \d+$/);
  assert.equal(h1!.description, 'Ellipsoidal head');
  assert.equal(list.complete, true);
  close(list.total, list.rows.reduce((s, r) => s + r.mass!, 0), 1e-9);
});

test('a part with no density has no mass, and the empty mass is printed as a lower bound', () => {
  const definition = vessel();
  const model = build(definition);
  const list = partsListOf(definition, model, kernel, { materials: { S1: { grade: 'SA-516-70', density: 7850 } } });
  assert.equal(list.complete, false);
  assert.equal(list.rows.find((r) => r.mark === 'S2')!.mass, null);
  close(list.total, list.rows.find((r) => r.mark === 'S1')!.mass!, 1e-9);

  const svg = partsList(definition, model, kernel, { title: 'Generic drum', materials: { S1: { grade: 'SA-516-70', density: 7850 } } });
  assert.match(svg, /PARTS LIST/);
  assert.match(svg, /EMPTY MASS, AT LEAST/);
  assert.match(svg, /≥ \d/);
  assert.match(svg, /H1, S2, H2, N1: no density, so no mass/);
  assert.match(svg, /SA-516-70/);
});

test('the notes box grows with its notes, so the last note never runs into the title block', () => {
  // No density anywhere: five notes, most of them two lines — more than a fixed box holds.
  const definition = vessel();
  const svg = partsList(definition, build(definition), kernel, { title: 'Generic drum' });
  const titleTop = Number(/<rect x="[\d.]+" y="([\d.]+)" width="190" height="56" class="frame"\/>/.exec(svg)![1]);
  const texts = [...svg.matchAll(/<text x="[\d.]+" y="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map((m) => ({ y: Number(m[1]), text: m[2]! }));
  const heading = texts.find((t) => t.text === 'NOTES')!;
  const notes = texts.filter((t) => t.y > heading.y && t.y < titleTop + 56 && /^(\d\. |   )/.test(t.text));
  assert.match(notes.at(-1)!.text, /not for construction/);
  for (const note of notes) assert.ok(note.y < titleTop - 1, `"${note.text}" at y ${note.y} is inside the title block at ${titleTop}`);
  // And the box's own top rule is drawn above the heading.
  assert.ok(svg.includes(`y1="${(heading.y - 4).toFixed(2)}"`), 'the notes box is ruled at its own top');
});

test("a tubesheet's stubs weigh nothing, and a bundle weighs every tube on its pattern, drawn or not", () => {
  const exchanger: AssemblyDefinition = JSON.parse(readFileSync(new URL('./fixtures/generic/fixed-exchanger.json', import.meta.url), 'utf8'));
  const steel = { grade: 'Test steel', density: 8000 };
  const everything = (definition: AssemblyDefinition) => Object.fromEntries(definition.components.map((c) => [c.id, steel]));
  const row = (list: ReturnType<typeof partsListOf>, id: string) => list.rows.find((r) => r.componentId === id)!;
  const annulus = (od: number, wall: number) => Math.PI * ((od / 2) ** 2 - (od / 2 - wall) ** 2);

  const list = partsListOf(exchanger, build(exchanger), kernel, { materials: everything(exchanger) });
  // The plate less its holes, the tube walls expanded into them put back: its stubs are the
  // bundle's tubes and are weighed with it. Its holes are where the tubes go: its own pattern, less
  // the centres the bundle clears for its pass lane.
  const built = build(exchanger);
  const data = built.parts.find((p) => p.componentId === 'T1')!.idealisations![0]!.data;
  const bundle = built.parts.find((p) => p.componentId === 'B')!.bundle!;
  assert.equal(data.count, bundle.count);
  assert.ok((data.patternCount as number) > bundle.count, `${data.patternCount} centres on the pattern, ${bundle.count} drilled`);
  const holes = data.count as number;
  const plate = Math.PI * 360 ** 2 * 50 - holes * Math.PI * (19.05 / 2 - 1.65) ** 2 * 50;
  close(row(list, 'T1').volume, plate, 1e-3 * plate);
  close(row(list, 'B').volume, bundle.count * annulus(19.05, 1.65) * 3000, 1e-6 * bundle.count * annulus(19.05, 1.65) * 3000);
  assert.equal(row(list, 'B').quantity, bundle.count);

  // Wider, with finer tubes: past three thousand, only the outer tubes are drawn, and all are weighed.
  const wide = (c: AssemblyDefinition['components'][number]) => {
    const d = { ...c.dimensions };
    for (const key of ['inside_diameter', 'shell_inside_diameter', 'channel_inside_diameter']) if (key in d) d[key] = 1200;
    if ('flange_outside_diameter' in d) d.flange_outside_diameter = 1320;
    if ('head_height' in d) d.head_height = 300;
    for (const [key, value] of Object.entries({ tube_pitch: 19, tube_outside_diameter: 15, tube_thickness: 1, tube_limit_radius: 570 })) if (key in d) d[key] = value;
    return { ...c, dimensions: d };
  };
  const big: AssemblyDefinition = { ...exchanger, components: exchanger.components.filter((c) => ['HF', 'CF', 'T1', 'S', 'T2', 'CR', 'HR', 'B'].includes(c.id)).map(wide) };
  const model = build(big);
  const tubes = model.parts.find((p) => p.componentId === 'B')!;
  const drawn = 1 + (tubes.copies?.[0]?.length ?? 0);
  assert.ok(tubes.bundle!.count > 3000 && drawn < tubes.bundle!.count, `${drawn} of ${tubes.bundle!.count} tubes drawn`);
  const bigList = partsListOf(big, model, kernel, { materials: everything(big) });
  assert.equal(row(bigList, 'B').quantity, tubes.bundle!.count);
  close(row(bigList, 'B').volume, tubes.bundle!.count * annulus(15, 1) * 3000, 1e-6 * tubes.bundle!.count * annulus(15, 1) * 3000);
});

test('a vessel with nothing built has no parts list', () => {
  const definition: AssemblyDefinition = { components: [], placements: {}, reversed: [] };
  assert.throws(() => partsList(definition, build(definition), kernel), DrawingError);
});
