// The vessel's parts list: every built part with its mark, what it is, its material, its wall, the
// stock it is made from and its mass — and the vessel's empty mass, the figure a lifting plan, a
// foundation and a transport permit all start from.
//
// The mass is the exact B-Rep volume of what was modelled times a density, nothing estimated: the
// part's own `mass_density` where it states one, else the density its material grade gives (handed
// in by the caller, who holds the grades). A part with neither has no mass on this sheet, and the
// total then says it is a lower bound: a sum with a hole in it looks like an answer, and an empty
// mass that is too small is the unsafe direction for a lift.

import type { AssemblyModel, BuiltPart } from '../assembly/buildAssembly.ts';
import { Sym, type AssemblyDefinition, type ComponentDefinition } from '../definition.ts';
import type { GeometryKernel } from '../kernel/GeometryKernel.ts';
import {
  DrawingError,
  LEFT_MARGIN,
  MARGIN,
  Page,
  RIGHT_COLUMN,
  ROW,
  SHEETS,
  TITLE_BLOCK,
  drawnParts,
  fmt,
  notesHeight,
  tagOf,
  type DrawingOptions,
  type SheetSize,
} from './sheet.ts';

/** One line of the list. */
export interface PartsListRow {
  readonly item: number;
  readonly componentId: string;
  readonly mark: string;
  readonly description: string;
  readonly grade: string | null;
  readonly thickness: number | null;
  readonly stock: string;
  readonly quantity: number;
  /** mm³, every solid of the part and every repeat of it. */
  readonly volume: number;
  /** kg/m³, and where it came from; null where neither the part nor its grade gives one. */
  readonly density: { readonly value: number; readonly source: 'part' | 'grade' } | null;
  /** kg, null without a density. */
  readonly mass: number | null;
}

export interface PartsList {
  readonly rows: readonly PartsListRow[];
  /** kg, over the rows that have a mass. */
  readonly total: number;
  /** Whether every row has a mass: otherwise `total` is a lower bound. */
  readonly complete: boolean;
}

/** Courses developed into a rolled plate, on the mean diameter. */
const ROLLED = new Set(['cylindrical_shell']);

/** The list itself, without the sheet: the run in order up the axis, then what is mounted on it. */
export function partsListOf(
  definition: AssemblyDefinition,
  model: AssemblyModel,
  kernel: GeometryKernel,
  options: DrawingOptions = {}
): PartsList {
  const components = new Map(definition.components.map((c) => [c.id, c]));
  const parts = drawnParts(model).filter((p) => components.has(p.componentId));
  if (parts.length === 0) throw new DrawingError('No part of the vessel is built: nothing to list');
  const run = parts.filter((p) => p.hostId === null).sort((a, b) => components.get(a.componentId)!.position - components.get(b.componentId)!.position);
  const order = new Map(run.map((p, i) => [p.componentId, i]));
  const mounted = parts
    .filter((p) => p.hostId !== null)
    .sort((a, b) => (order.get(a.hostId!) ?? 1e9) - (order.get(b.hostId!) ?? 1e9) || a.name.localeCompare(b.name, 'en', { numeric: true }));

  const rows = [...run, ...mounted].map((part, i): PartsListRow => {
    const component = components.get(part.componentId)!;
    // A bundle draws only its outer tubes past a few thousand: it weighs every tube on its pattern.
    const repeats = part.solids.map((_, k) => (k === 0 && part.bundle ? part.bundle.count : 1 + (part.copies?.[k]?.length ?? 0)));
    // A solid that only stands in for what an idealisation left out — a tubesheet's tube stubs,
    // which are the bundle's tubes — is drawn on screen and weighs nothing here.
    const standIns = new Set((part.idealisations ?? []).flatMap((i) => i.standIns ?? []));
    const excess = (part.idealisations ?? []).reduce((sum, i) => sum + (i.excessVolume ?? 0), 0);
    const volume = part.solids.reduce((sum, solid, k) => (standIns.has(k) ? sum : sum + kernel.volume(solid) * repeats[k]!), 0) - excess;
    const material = options.materials?.[part.componentId];
    const stated = component.dimensions[Sym.MASS_DENSITY];
    const density =
      stated !== undefined && stated > 0
        ? { value: stated, source: 'part' as const }
        : material?.density !== undefined && material.density > 0
          ? { value: material.density, source: 'grade' as const }
          : null;
    return {
      item: i + 1,
      componentId: part.componentId,
      mark: tagOf(part.name) ?? part.name,
      description: describe(part.kind),
      grade: material?.grade ?? null,
      thickness: component.dimensions[Sym.THICKNESS] ?? component.dimensions[Sym.NOZZLE_THICKNESS] ?? null,
      stock: stockOf(part, component, kernel),
      // A part that is one solid repeated is that many pieces; anything else is one assembly.
      quantity: part.solids.length === 1 ? repeats[0]! : 1,
      volume,
      density,
      mass: density ? (volume * density.value) / 1e9 : null,
    };
  });
  return {
    rows,
    total: rows.reduce((sum, r) => sum + (r.mass ?? 0), 0),
    complete: rows.every((r) => r.mass !== null),
  };
}

/** `tank_conical_bottom` → `Tank conical bottom`. */
function describe(kind: string): string {
  const words = kind.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * What the part is cut from, where the definition says so exactly — a course's rolled plate on its
 * mean diameter, a nozzle's pipe — and otherwise the finished part's overall envelope, which is
 * what a buyer needs to size the stock and is never offered as a cut size.
 */
function stockOf(part: BuiltPart, component: ComponentDefinition, kernel: GeometryKernel): string {
  const d = component.dimensions;
  if (ROLLED.has(part.kind) && d[Sym.INSIDE_DIAMETER] && d[Sym.THICKNESS] && d[Sym.COURSE_LENGTH]) {
    const t = d[Sym.THICKNESS]!;
    return `PL ${fmt1(t)} × ${fmt(Math.PI * (d[Sym.INSIDE_DIAMETER]! + t))} × ${fmt(d[Sym.COURSE_LENGTH]!)}`;
  }
  if (d[Sym.NOZZLE_INSIDE_DIAMETER] && d[Sym.NOZZLE_THICKNESS]) {
    const t = d[Sym.NOZZLE_THICKNESS]!;
    return `Pipe Ø${fmt1(d[Sym.NOZZLE_INSIDE_DIAMETER]! + 2 * t)} × ${fmt1(t)}`;
  }
  const boxes = part.solids.map((s) => kernel.bounds(s));
  const span = [0, 1, 2].map((k) => Math.max(...boxes.map((b) => b.max[k]!)) - Math.min(...boxes.map((b) => b.min[k]!)));
  return `Env. ${span.map(fmt).join(' × ')}`;
}

/** A thickness or a pipe size: whole millimetres where it is whole, one decimal otherwise. */
const fmt1 = (value: number) => (Math.abs(value - Math.round(value)) < 0.05 ? fmt(value) : value.toFixed(1));
const kg = (value: number) => (value >= 100 ? fmt(value) : value.toFixed(1));

const COLUMNS = [
  { title: 'ITEM', width: 12 },
  { title: 'MARK', width: 24 },
  { title: 'DESCRIPTION', width: 74 },
  { title: 'MATERIAL', width: 52 },
  { title: 'THK', width: 16 },
  { title: 'STOCK', width: 70 },
  { title: 'QTY', width: 14 },
  { title: 'MASS kg', width: 24 },
] as const;
const TABLE_WIDTH = COLUMNS.reduce((s, c) => s + c.width, 0);

/** The parts list on an ISO A sheet: the smallest that takes every row. */
export function partsList(definition: AssemblyDefinition, model: AssemblyModel, kernel: GeometryKernel, options: DrawingOptions = {}): string {
  const list = partsListOf(definition, model, kernel, options);
  const fromPart = list.rows.filter((r) => r.density?.source === 'part').length;
  const fromGrade = list.rows.filter((r) => r.density?.source === 'grade').length;
  const missing = list.rows.filter((r) => r.mass === null);
  const notes = [
    'Masses are the exact volume of each modelled part times its density; weld metal, gaskets, bolting and anything not modelled are not included.',
    `Density ${[
      ...(fromGrade > 0 ? [`from the material grade on ${fromGrade} part${fromGrade === 1 ? '' : 's'}`] : []),
      ...(fromPart > 0 ? [`stated on the part itself on ${fromPart}`] : []),
    ].join(', ') || 'stated on no part'}.`,
    ...(missing.length > 0
      ? [`${missing.map((r) => r.mark).join(', ')}: no density, so no mass; the empty mass is a lower bound.`]
      : []),
    'STOCK: PL t × developed length × width for a rolled course, on its mean diameter; pipe OD × wall for a nozzle; otherwise the finished part\'s envelope, not a cut size.',
    'Generated from the vessel definition: not for construction until checked and approved.',
  ];
  const notesH = notesHeight(notes);
  const frame = (sheet: SheetSize) => ({ x: LEFT_MARGIN, y: MARGIN, w: sheet.width - LEFT_MARGIN - MARGIN, h: sheet.height - 2 * MARGIN });
  const capacity = (sheet: SheetSize) => Math.floor((frame(sheet).h - TITLE_BLOCK - notesH - 20) / ROW) - 2;
  const sheet = SHEETS.find((s) => capacity(s) >= list.rows.length) ?? SHEETS[SHEETS.length - 1]!;
  const fit = Math.min(list.rows.length, capacity(sheet));

  const page = new Page();
  const { out, line, text } = page;
  const f = frame(sheet);
  out.push(`<rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" class="frame"/>`);

  // ---------------------------------------------------------------- the table, the frame's width
  const tableX = f.x + 5;
  const tableY = f.y + 12;
  const tw = f.w - 10;
  const stretch = tw / TABLE_WIDTH;
  const xs = COLUMNS.reduce<number[]>((acc, c, i) => [...acc, (acc[i] ?? 0) + c.width * stretch], [0]);
  text(tableX, tableY - 2, 'PARTS LIST', { size: 3.6, bold: true });
  const bodyRows = fit + 2;
  out.push(`<rect x="${tableX}" y="${tableY}" width="${tw}" height="${bodyRows * ROW}" class="cell"/>`);
  COLUMNS.forEach((c, i) => {
    if (i > 0) line(tableX + xs[i]!, tableY, tableX + xs[i]!, tableY + bodyRows * ROW, 'cellLine');
    text(tableX + xs[i]! + 1.5, tableY + 4.8, c.title, { size: 2.6, bold: true });
  });
  const cell = (i: number, y: number, value: string, bold = false) => {
    const right = i >= 6;
    text(right ? tableX + xs[i + 1]! - 1.5 : tableX + xs[i]! + 1.5, y + 4.8, value, { size: 2.6, bold, anchor: right ? 'end' : 'start' });
  };
  list.rows.slice(0, fit).forEach((r, k) => {
    const y = tableY + (k + 1) * ROW;
    line(tableX, y, tableX + tw, y, 'cellLine');
    [String(r.item), r.mark, r.description, r.grade ?? '—', r.thickness === null ? '—' : fmt1(r.thickness), r.stock, String(r.quantity), r.mass === null ? '—' : kg(r.mass)].forEach(
      (value, i) => cell(i, y, value)
    );
  });
  const totalY = tableY + (fit + 1) * ROW;
  line(tableX, totalY, tableX + tw, totalY, 'frame');
  cell(2, totalY, list.complete ? 'EMPTY MASS' : 'EMPTY MASS, AT LEAST', true);
  cell(7, totalY, `${list.complete ? '' : '≥ '}${kg(list.total)}`, true);
  if (list.rows.length > fit) text(tableX, totalY + ROW + 4, `… and ${list.rows.length - fit} more parts, in the total`, { size: 2.4 });

  // ---------------------------------------------------------------- notes and title block
  const columnX = f.x + f.w - RIGHT_COLUMN;
  const titleY = f.y + f.h - TITLE_BLOCK;
  const notesY = titleY - notesH;
  line(columnX, notesY, f.x + f.w, notesY, 'cellLine');
  line(columnX, notesY, columnX, f.y + f.h, 'cellLine');
  page.notes(columnX + 5, notesY, notes);
  page.titleBlock(columnX, titleY, 'PARTS LIST', 'NTS', sheet, options);
  return page.document(sheet, `${options.title ?? 'Vessel'} — parts list`);
}
