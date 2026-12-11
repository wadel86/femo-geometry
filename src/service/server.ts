// The geometry service: the kernel, server-side, behind three plain HTTP routes.
//
// The platform calls it through its `GeometryGateway` port and caches what it answers by a hash
// of the definition, so this process keeps nothing but the kernel and the builder's caches —
// restart it at will. No framework: `node:http` and JSON, the kernel being the only dependency.
//
//   GET  /health   → {"status":"UP", "revision": ..., ...}
//   GET  /catalogue → the draft entries: status, specimen, parameters, ports, joint
//   POST /resolve  {definition, mode?} → ResolvedGeometry
//   POST /step     {definition, mode?} → the STEP file (model/step), or 422 with the refusals
//   POST /fluid-domain {definition, chamber, extension?, format?} → the fluid domain of the
//                  chamber the opening `chamber` leads into: its manifest (format 'manifest', the
//                  default) or its STEP ('step'); 422 with the input to change when it cannot be
//                  derived
//   POST /drawing  {definition, title?, sheet?, materials?, designData?} → a drawing (image/svg+xml)
//                  on an ISO A sheet. `designData` [{label, value}] is the general arrangement's
//                  design data table, worded by the caller.
//                  sheet 'general_arrangement', the default: the elevation by hidden-line removal,
//                  the orientation diagram, the dimensions, the nozzle schedule and the title
//                  block. sheet 'nozzle_details': each nozzle cut through its own axis, hatched,
//                  with its bore, outside diameter, projection, walls and pad. sheet
//                  'shell_development': each rolled course and cone flat on its mean diameter,
//                  its holes unrolled to their true shape, with a marking-out table. sheet
//                  'head_details': each formed head's section and plan, as it is ordered, its
//                  holes where they meet its mean surface, with a marking-out table. sheet
//                  'tubesheet_layout': each drilling layout's face view, section and pattern
//                  detail, with its drilling data. sheet 'parts_list': every part with its
//                  material, wall, stock and mass, and the empty mass; `materials`
//                  {componentId: {grade?, density? kg/m³}} names what the definition does not.
//                  sheet 'support_details': each support design cut to show its profile — a
//                  saddle across the vessel axis, a skirt, lug or leg through it — with its
//                  overall sizes, its centre height and its stated sizes. sheet 'weld_map':
//                  every welded joint ballooned on a section through the axis, and scheduled
//                  with its ASME VIII-2 §4.2.2 category. 422 'No drawing'
//                  where there is nothing to draw or it does not fit an A0 sheet
//   POST /import   the STEP file itself, as the body → {revision, definition, frame, solids, read,
//                  notRead}: the vessel read back from its solids' surfaces — the axis, the run,
//                  the heads, the nozzles — as a definition to build and edit, with what each part
//                  was read from and what was not read; 400 where the body is no STEP file, 422
//                  'Not a vessel' with the reason where no vessel can be read from it
//
// Errors are RFC 7807 problem documents, as the platform's own are.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AssemblyBuilder } from '../assembly/buildAssembly.ts';
import {
  GEOMETRY_FORMAT_VERSION,
  RefusedError,
  resolveGeometry,
  stepOf,
  type GeometryMode,
} from '../assembly/resolve.ts';
import { DECLARATIONS, DRAFT_ENTRIES, OUT_OF_SCOPE, TUBE_MODEL } from '../catalogue/draftEntries.ts';
import type { AssemblyDefinition } from '../definition.ts';
import { applyConstructionDetails, withDetailNotes } from '../details/apply.ts';
import { DrawingError, generalArrangement } from '../drawing/generalArrangement.ts';
import { headDetails } from '../drawing/headDetails.ts';
import { partsList } from '../drawing/partsList.ts';
import type { DrawingOptions } from '../drawing/sheet.ts';
import { nozzleDetails } from '../drawing/nozzleDetails.ts';
import { shellDevelopment } from '../drawing/shellDevelopment.ts';
import { supportDetails } from '../drawing/supportDetails.ts';
import { weldMap } from '../drawing/weldMap.ts';
import { tubesheetLayout } from '../drawing/tubesheetLayout.ts';
import { FluidDomainError, fluidDomain, fluidManifest, fluidStep } from '../fluid/fluidDomain.ts';
import { ImportError, measuredInto, recogniseVessel } from '../import/recognise.ts';
import { createBrepjsKernel } from '../kernel/brepjsKernel.ts';

const PORT = Number(process.env.GEOMETRY_PORT ?? 8095);
const HOST = process.env.GEOMETRY_HOST ?? '127.0.0.1';
/** An assembly definition is a few kilobytes; anything past this is not one. */
const MAX_BODY = 8 * 1024 * 1024;
/** A STEP file of a whole vessel, every nozzle and support in it, is a few tens of megabytes. */
const MAX_STEP = 64 * 1024 * 1024;

/** The sheets of a vessel's drawing set, by the name POST /drawing asks for them. */
const SHEETS: Record<string, typeof generalArrangement> = {
  general_arrangement: generalArrangement,
  nozzle_details: nozzleDetails,
  shell_development: shellDevelopment,
  head_details: headDetails,
  tubesheet_layout: tubesheetLayout,
  parts_list: partsList,
  support_details: supportDetails,
  weld_map: weldMap,
};

/** `materials`, `{componentId: {grade?, density?}}`, checked: a density is kg/m³ and positive. */
function materialsOf(value: unknown): DrawingOptions['materials'] {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequest('"materials" maps a component id to {grade?, density?}');
  }
  const out: Record<string, { grade?: string; density?: number }> = {};
  for (const [id, entry] of Object.entries(value)) {
    const { grade, density } = (entry ?? {}) as { grade?: unknown; density?: unknown };
    if (grade !== undefined && typeof grade !== 'string') throw new BadRequest(`"materials.${id}.grade" is a designation, a string`);
    if (density !== undefined && !(typeof density === 'number' && Number.isFinite(density) && density > 0)) {
      throw new BadRequest(`"materials.${id}.density" is kg/m³, a positive number`);
    }
    out[id] = { ...(grade !== undefined ? { grade } : {}), ...(density !== undefined ? { density } : {}) };
  }
  return out;
}

/** `designData`, `[{label, value}]`, checked: both strings. */
function designDataOf(value: unknown): DrawingOptions['designData'] {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new BadRequest('"designData" is a list of {label, value}');
  return value.map((entry, i) => {
    const { label, value: datum } = (entry ?? {}) as { label?: unknown; value?: unknown };
    if (typeof label !== 'string' || typeof datum !== 'string') throw new BadRequest(`"designData[${i}]" is {label, value}, both strings`);
    return { label, value: datum };
  });
}

/**
 * Changes whenever the kernel would draw the same recipe differently: a hash of its own sources
 * and of the OpenCascade build under it. The platform puts it in every cache key.
 */
async function revisionOf(): Promise<string> {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const hash = createHash('sha256');
  const files = (await readdir(join(root, 'src'), { recursive: true }))
    .filter((file) => file.endsWith('.ts'))
    .sort();
  for (const file of files) {
    hash.update(file).update(await readFile(join(root, 'src', file)));
  }
  for (const name of ['brepjs', 'occt-wasm']) {
    const manifest = JSON.parse(await readFile(join(root, 'node_modules', name, 'package.json'), 'utf8'));
    hash.update(`${name}@${manifest.version}`);
  }
  return hash.digest('hex').slice(0, 16);
}

const started = performance.now();
const revision = await revisionOf();
const kernel = await createBrepjsKernel();
const builder = new AssemblyBuilder(kernel);
console.log(`[geometry] revision ${revision}, OpenCascade loaded in ${(performance.now() - started).toFixed(0)} ms`);

class BadRequest extends Error {}

const server = createServer((request, response) => {
  handle(request, response).catch((error: unknown) => {
    if (error instanceof BadRequest) {
      problem(response, 400, 'Bad request', error.message);
    } else if (error instanceof RefusedError) {
      problem(response, 422, 'Not ready for analysis', error.message, { refusals: error.refusals });
    } else if (error instanceof DrawingError) {
      problem(response, 422, 'No drawing', error.message);
    } else if (error instanceof ImportError) {
      problem(response, 422, 'Not a vessel', error.message);
    } else if (error instanceof FluidDomainError) {
      problem(response, 422, 'No fluid domain', error.message, { parameter: error.parameter });
    } else {
      console.error('[geometry]', error);
      problem(response, 500, 'Geometry failed', error instanceof Error ? error.message : String(error));
    }
  });
});

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;

  if (request.method === 'GET' && path === '/health') {
    json(response, 200, { status: 'UP', kernel: 'occt-wasm', revision, formatVersion: GEOMETRY_FORMAT_VERSION });
    return;
  }
  if (request.method === 'GET' && path === '/catalogue') {
    // The draft entries, their specimens included: a mesh-side recipe can resolve one as is.
    json(response, 200, { revision, entries: DRAFT_ENTRIES, outOfScope: OUT_OF_SCOPE, declarations: DECLARATIONS, tubeModel: TUBE_MODEL });
    return;
  }
  if (request.method === 'POST' && (path === '/resolve' || path === '/step')) {
    const { definition: declared, mode } = parse(await body(request));
    const startedAt = performance.now();
    // The construction details become dimensions and joint parameters before anything is built.
    const { definition, details } = applyConstructionDetails(declared);
    const model = withDetailNotes(builder.build(definition), details);
    if (path === '/resolve') {
      json(response, 200, resolveGeometry(definition, model, kernel, { mode, details }));
    } else {
      const step = stepOf(definition, model, kernel, mode);
      response.writeHead(200, { 'Content-Type': 'model/step', 'Content-Length': Buffer.byteLength(step) });
      response.end(step);
    }
    console.log(`[geometry] ${path} ${mode}, ${definition.components.length} components, ${(performance.now() - startedAt).toFixed(0)} ms`);
    return;
  }
  if (request.method === 'POST' && path === '/fluid-domain') {
    const raw = await body(request);
    const { definition: declared } = parse(raw);
    const { chamber, extension, format = 'manifest' } = JSON.parse(raw) as { chamber?: unknown; extension?: unknown; format?: unknown };
    if (typeof chamber !== 'string' || chamber.length === 0) throw new BadRequest('Expected "chamber": the id of an opening that leads into it');
    if (extension !== undefined && !(typeof extension === 'number' && extension >= 0)) throw new BadRequest('"extension" is a length in mm, zero or more');
    if (format !== 'manifest' && format !== 'step') throw new BadRequest(`Unknown format "${String(format)}": manifest or step`);
    const startedAt = performance.now();
    const { definition, details } = applyConstructionDetails(declared);
    // A fluid domain's walls are turned so their seam clears the nozzles; the structural export's are not.
    const model = withDetailNotes(builder.build(definition, { seams: 'clear_of_openings' }), details);
    const domain = fluidDomain(definition, model, kernel, { chamber, ...(extension !== undefined ? { extension } : {}) });
    if (format === 'manifest') {
      json(response, 200, { revision, ...fluidManifest(domain, kernel) });
    } else {
      const step = fluidStep(domain, kernel);
      response.writeHead(200, { 'Content-Type': 'model/step', 'Content-Length': Buffer.byteLength(step) });
      response.end(step);
    }
    console.log(`[geometry] ${path} ${chamber} ${format}, ${(performance.now() - startedAt).toFixed(0)} ms`);
    return;
  }
  if (request.method === 'POST' && path === '/drawing') {
    const raw = await body(request);
    const { definition: declared } = parse(raw);
    const { title, sheet = 'general_arrangement', materials, designData } = JSON.parse(raw) as {
      title?: unknown;
      sheet?: unknown;
      materials?: unknown;
      designData?: unknown;
    };
    if (title !== undefined && typeof title !== 'string') throw new BadRequest('"title" is the vessel\'s name, a string');
    const checkedMaterials = materialsOf(materials);
    const checkedDesignData = designDataOf(designData);
    // Own keys only: "toString" is no sheet.
    const draw = typeof sheet === 'string' && Object.hasOwn(SHEETS, sheet) ? SHEETS[sheet] : undefined;
    if (draw === undefined) {
      throw new BadRequest(`"sheet" is ${Object.keys(SHEETS).map((s) => `"${s}"`).join(', ')}; "general_arrangement" by default`);
    }
    const startedAt = performance.now();
    const { definition, details } = applyConstructionDetails(declared);
    const model = withDetailNotes(builder.build(definition), details);
    const svg = draw(definition, model, kernel, {
      ...(title ? { title } : {}),
      revision,
      ...(checkedMaterials ? { materials: checkedMaterials } : {}),
      ...(checkedDesignData ? { designData: checkedDesignData } : {}),
    });
    response.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Content-Length': Buffer.byteLength(svg) });
    response.end(svg);
    console.log(`[geometry] ${path} ${sheet}, ${definition.components.length} components, ${(performance.now() - startedAt).toFixed(0)} ms`);
    return;
  }
  if (request.method === 'POST' && path === '/import') {
    const step = await body(request, MAX_STEP);
    if (!/^\s*ISO-10303-21;/.test(step)) throw new BadRequest('The body is not a STEP file: it does not open with "ISO-10303-21;"');
    const startedAt = performance.now();
    let solids;
    try {
      solids = kernel.importStep(step);
    } catch (error) {
      throw new BadRequest(`OpenCascade could not read the STEP file: ${error instanceof Error ? error.message : String(error)}`);
    }
    // A support's distance to the nearest discontinuity is in no surface: measured off what was read.
    const recognition = measuredInto(recogniseVessel(kernel, solids), builder);
    json(response, 200, { revision, ...recognition });
    console.log(
      `[geometry] ${path} ${solids.length} solids → ${recognition.definition.components.length} parts, ${recognition.notRead.length} not read, ${(performance.now() - startedAt).toFixed(0)} ms`
    );
    return;
  }
  problem(response, 404, 'Not found', `No route ${request.method} ${path}`);
}

function parse(raw: string): { definition: AssemblyDefinition; mode: GeometryMode } {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new BadRequest('The body is not JSON');
  }
  const { definition, mode = 'display' } = (payload ?? {}) as { definition?: AssemblyDefinition; mode?: string };
  if (!definition || !Array.isArray(definition.components)) {
    throw new BadRequest('Expected {"definition": {"components": [...], "placements": {...}, "reversed": [...]}}');
  }
  if (mode !== 'display' && mode !== 'analysis') {
    throw new BadRequest(`Unknown mode "${mode}": display or analysis`);
  }
  return {
    definition: {
      components: definition.components,
      placements: definition.placements ?? {},
      reversed: definition.reversed ?? [],
      ...(Number.isFinite(definition.layoutRevision) ? { layoutRevision: definition.layoutRevision } : {}),
      ...(definition.joints && typeof definition.joints === 'object' ? { joints: definition.joints } : {}),
      ...(definition.details && typeof definition.details === 'object' ? { details: definition.details } : {}),
      ...(definition.acceptedIdealisations && typeof definition.acceptedIdealisations === 'object'
        ? { acceptedIdealisations: definition.acceptedIdealisations }
        : {}),
    },
    mode,
  };
}

function body(request: IncomingMessage, limit = MAX_BODY): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new BadRequest(`The body exceeds ${limit} bytes`));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function json(response: ServerResponse, status: number, value: unknown): void {
  const text = JSON.stringify(value);
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  response.end(text);
}

function problem(response: ServerResponse, status: number, title: string, detail: string, extra: object = {}): void {
  if (response.headersSent) {
    response.end();
    return;
  }
  const text = JSON.stringify({ type: 'about:blank', title, status, detail, ...extra });
  response.writeHead(status, { 'Content-Type': 'application/problem+json', 'Content-Length': Buffer.byteLength(text) });
  response.end(text);
}

server.listen(PORT, HOST, () => console.log(`[geometry] listening on http://${HOST}:${PORT}`));
