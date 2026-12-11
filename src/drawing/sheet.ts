// What every drawing of a vessel shares: the ISO sheets and scales it is laid out on, the openings
// it names and how it marks them, the SVG it is written as and the title block that closes it. The
// general arrangement and the nozzle details are two sheets of one set, so they mark an opening
// the same way and print the same block.
import { toAssembly, toAssemblyVector, type AssemblyModel, type BuiltPart, type Opening } from '../assembly/buildAssembly.ts';
import type { AssemblyDefinition, ComponentDefinition } from '../definition.ts';
import type { Vec3 } from '../kernel/GeometryKernel.ts';

export interface DrawingOptions {
  /** The vessel's name, for the title block. */
  readonly title?: string;
  /** The kernel's revision, printed in the title block so a drawing names the geometry it shows. */
  readonly revision?: string;
  /** The date printed in the title block, ISO; today when absent. */
  readonly date?: string;
  /**
   * Each part's material, by component id, as the caller resolved it: the grade's designation and
   * its density in kg/m³. The definition names no grade, so a sheet that needs one is told it.
   */
  readonly materials?: Readonly<Record<string, { readonly grade?: string; readonly density?: number }>>;
  /**
   * The vessel's design data as the caller words it — design pressure, temperature, corrosion
   * allowance and the rest, each a label and a value with its unit — printed as the general
   * arrangement's design data table. The definition holds none of it: the conditions are the
   * assembly's, and which classification a code names (an examination group, a construction
   * category) is the caller's to say, so the kernel prints rows rather than reading fields.
   */
  readonly designData?: readonly { readonly label: string; readonly value: string }[];
}

export class DrawingError extends Error {}

/** ISO 216 A sheets, landscape, in mm. */
export const SHEETS = [
  { name: 'A3', width: 420, height: 297 },
  { name: 'A2', width: 594, height: 420 },
  { name: 'A1', width: 841, height: 594 },
  { name: 'A0', width: 1189, height: 841 },
] as const;
export type SheetSize = (typeof SHEETS)[number];
/** ISO 5455 reduction scales, as the denominator of 1:n. */
export const SCALES = [1, 2, 5, 10, 20, 25, 50, 100, 200] as const;

export const LEFT_MARGIN = 20;
export const MARGIN = 10;
export const RIGHT_COLUMN = 190;
export const ROW = 7;
export const TITLE_BLOCK = 56;
/** The smallest notes box; {@link notesHeight} grows it to what the notes need. */
export const NOTES = 34;
export const TEXT = 3.5;
const NOTE_LINE = 4.2;
const MAX_NOTES = 6;

/**
 * The notes as the box prints them: numbered, at most six, each wrapped at a word and never cut —
 * a note that loses its end can say the opposite of what it meant.
 */
export function noteLines(notes: readonly string[]): string[] {
  const lines: string[] = [];
  notes.slice(0, MAX_NOTES).forEach((n, i) => {
    let current = '';
    for (const word of `${i + 1}. ${n}`.split(' ')) {
      if (current && (current + ' ' + word).length > 95) {
        lines.push(current);
        current = '   ' + word;
      } else current = current ? current + ' ' + word : word;
    }
    lines.push(current);
  });
  return lines;
}

/**
 * How tall the notes box above the title block must be for these notes: never less than
 * {@link NOTES}, and tall enough that the last line clears the title block. A sheet measures its
 * notes BEFORE laying anything out above them, since the box takes its height from them.
 */
export function notesHeight(notes: readonly string[]): number {
  return Math.max(NOTES, 7 + noteLines(notes).length * NOTE_LINE);
}

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a: Vec3): Vec3 => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / n, a[1] / n, a[2] / n];
};
export const fmt = (value: number) => String(Math.round(value));
export const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An opening and the part that makes it, in the assembly's frame. */
export interface Placed {
  readonly part: BuiltPart;
  readonly component: ComponentDefinition;
  readonly host: BuiltPart;
  readonly opening: Opening;
  readonly origin: Vec3;
  /** Unit, pointing out of the host. */
  readonly axis: Vec3;
}

export interface Openings {
  /** In definition order. */
  readonly placed: readonly Placed[];
  /** An opening's mark on every sheet: N1, M2 — its own tag, or the next free N-number. */
  readonly markOf: (name: string) => string;
  /** What it is for: its name less its tag, or its kind where the name is only a tag. */
  readonly serviceOf: (p: Placed) => string;
}

/** Every opening a drawn part makes for another drawn part, marked once for the whole set. */
export function openingsOf(definition: AssemblyDefinition, drawn: readonly BuiltPart[]): Openings {
  const byId = new Map(definition.components.map((c) => [c.id, c]));
  const placed: Placed[] = [];
  for (const host of drawn) {
    for (const opening of host.openings) {
      const part = drawn.find((p) => p.componentId === opening.componentId);
      const component = byId.get(opening.componentId);
      if (!part || !component) continue;
      placed.push({
        part,
        component,
        host,
        opening,
        origin: toAssembly(opening.frame.origin, host.transform),
        axis: unit(toAssemblyVector(opening.frame.axis, host.transform)),
      });
    }
  }
  placed.sort((a, b) => definition.components.indexOf(a.component) - definition.components.indexOf(b.component));
  // A name that starts with a tag keeps it; any other opening is given the next free N-number, in
  // definition order, and its whole name becomes its service.
  const taken = new Set(placed.map((p) => tagOf(p.component.name)).filter((t): t is string => t !== null));
  const marks = new Map<string, string>();
  let next = 1;
  for (const p of placed) {
    let mark = tagOf(p.component.name);
    if (mark === null) {
      while (taken.has(`N${next}`)) next++;
      mark = `N${next}`;
      taken.add(mark);
    }
    marks.set(p.component.name, mark);
  }
  return {
    placed,
    markOf: (name) => marks.get(name) ?? name,
    serviceOf: (p) => {
      const name = p.component.name;
      const tag = tagOf(name);
      return (tag === null ? name : name.slice(tag.length).trim()) || p.component.kind.replace(/_/g, ' ');
    },
  };
}

/** The parts a drawing can show: built, with something to draw. */
export function drawnParts(model: AssemblyModel): BuiltPart[] {
  return model.parts.filter((p) => p.status === 'drawn' && p.solids.length > 0);
}

/** An opening's mark: the first word of its name where that is a tag (N1, M2, LG3, A1), null otherwise. */
export function tagOf(name: string): string | null {
  const first = name.trim().split(/\s+/)[0] ?? '';
  return /^[A-Z]{1,4}\d+[A-Z]?$/i.test(first) ? first : null;
}

/** The angle of a direction round the vessel axis, whole degrees from +X towards +Y, in [0, 360). */
export function azimuth(v: Vec3): number {
  const degrees = Math.round((Math.atan2(v[1], v[0]) * 180) / Math.PI);
  return ((degrees % 360) + 360) % 360;
}

/** How far a nozzle stands out from the wall, as its definition states it; its bore when it does not. */
export function projectionOf(component: ComponentDefinition): number {
  const d = component.dimensions;
  return d.nozzle_outward_projection ?? (d.nozzle_inside_diameter ?? 50);
}

export interface TextOptions {
  readonly size?: number;
  readonly anchor?: 'start' | 'middle' | 'end';
  readonly rotate?: boolean;
  readonly bold?: boolean;
}

/** The elements of one sheet, in paper millimetres, y running down. */
export class Page {
  readonly out: string[] = [];

  readonly line = (x1: number, y1: number, x2: number, y2: number, cls: string) => {
    this.out.push(`<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}" class="${cls}"/>`);
  };

  readonly text = (x: number, y: number, value: string, opts: TextOptions = {}) => {
    this.out.push(
      `<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" font-size="${opts.size ?? TEXT}" text-anchor="${opts.anchor ?? 'start'}"${opts.bold ? ' font-weight="bold"' : ''}${
        opts.rotate ? ` transform="rotate(-90 ${x.toFixed(2)} ${y.toFixed(2)})"` : ''
      }>${esc(value)}</text>`
    );
  };

  /** The notes, numbered, in a box {@link notesHeight} high whose top is at y. */
  notes(x: number, y: number, notes: readonly string[]) {
    this.text(x, y + 4, 'NOTES', { size: 3.2, bold: true });
    noteLines(notes).forEach((line, i) => this.text(x, y + 9 + i * NOTE_LINE, line, { size: 2.3 }));
  }

  /** The title block, RIGHT_COLUMN wide and TITLE_BLOCK high, its top left corner at (x, y). */
  titleBlock(x: number, y: number, what: string, scale: string, sheet: SheetSize, options: DrawingOptions) {
    const tb = { x, y, w: RIGHT_COLUMN, h: TITLE_BLOCK };
    this.out.push(`<rect x="${tb.x}" y="${tb.y}" width="${tb.w}" height="${tb.h}" class="frame"/>`);
    this.line(tb.x, tb.y + 22, tb.x + tb.w, tb.y + 22, 'cellLine');
    this.line(tb.x, tb.y + 34, tb.x + tb.w, tb.y + 34, 'cellLine');
    this.line(tb.x, tb.y + 45, tb.x + tb.w, tb.y + 45, 'cellLine');
    this.line(tb.x + tb.w / 2, tb.y + 22, tb.x + tb.w / 2, tb.y + tb.h, 'cellLine');
    this.text(tb.x + 4, tb.y + 9, options.title ?? 'Vessel', { size: 5, bold: true });
    this.text(tb.x + 4, tb.y + 17, what, { size: 3.5 });
    const cell = (cx: number, cy: number, label: string, value: string) => {
      this.text(cx + 2, cy + 3.4, label, { size: 2 });
      this.text(cx + 2, cy + 9, value, { size: 3.2 });
    };
    cell(tb.x, tb.y + 22, 'SCALE', scale);
    cell(tb.x + tb.w / 2, tb.y + 22, 'SHEET', `${sheet.name}, landscape`);
    cell(tb.x, tb.y + 34, 'UNITS', 'mm');
    cell(tb.x + tb.w / 2, tb.y + 34, 'DATE', options.date ?? new Date().toISOString().slice(0, 10));
    cell(tb.x, tb.y + 45, 'GEOMETRY REVISION', options.revision ?? '—');
    cell(tb.x + tb.w / 2, tb.y + 45, 'DRAWN BY', 'TRESCA, generated');
  }

  /** The finished SVG, the sheet's size in millimetres, with `extraStyle` and `extraDefs` added to the set's own. */
  document(sheet: SheetSize, title: string, extraStyle = '', extraDefs = ''): string {
    const W = sheet.width;
    const H = sheet.height;
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">` +
      `<title>${esc(title)}</title>` +
      `<style>${STYLE}${extraStyle}</style><defs>${DEFS}${extraDefs}</defs><rect width="${W}" height="${H}" fill="#fff"/>` +
      this.out.join('') +
      '</svg>'
    );
  }
}

const STYLE = [
  // A white halo, so a figure stays legible where it crosses the view's lines.
  'text{font-family:Helvetica,Arial,sans-serif;fill:#000;stroke:#fff;stroke-width:0.9;paint-order:stroke;stroke-linejoin:round}',
  '.frame{fill:none;stroke:#000;stroke-width:0.7}',
  '.visible{fill:none;stroke:#000;stroke-width:0.5;stroke-linejoin:round}',
  '.hidden{fill:none;stroke:#000;stroke-width:0.25;stroke-dasharray:3 1.5}',
  '.centre{stroke:#000;stroke-width:0.18;stroke-dasharray:12 2 2 2}',
  '.thin{fill:none;stroke:#000;stroke-width:0.18}',
  '.dim{stroke:#000;stroke-width:0.18;marker-start:url(#tick);marker-end:url(#tick)}',
  '.dim.both{marker-start:url(#arrow);marker-end:url(#arrow)}',
  '.head{fill:#eee;stroke:#000;stroke-width:0.25}',
  '.cell{fill:none;stroke:#000;stroke-width:0.25}',
  '.cellLine{stroke:#000;stroke-width:0.25}',
].join('');

const DEFS =
  '<marker id="tick" viewBox="-2 -2 4 4" markerWidth="4" markerHeight="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M-1.4,1.4L1.4,-1.4" stroke="#000" stroke-width="0.35"/></marker>' +
  '<marker id="arrow" viewBox="0 -1.5 4 3" refX="4" markerWidth="3" markerHeight="2.2" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0,-1.1L4,0L0,1.1Z" fill="#000"/></marker>';
