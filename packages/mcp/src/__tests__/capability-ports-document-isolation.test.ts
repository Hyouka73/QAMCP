import { ChildProcess } from 'node:child_process';
import { spawn as spawnMocked } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

import { DEFAULT_LIMITS, serializeEvidence, validateDocument, type DocumentValidationRequest } from '@qap/document-validator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createCapabilityPorts,
  type DocumentIsolationLimits,
  type DocumentValidation,
  type DocumentValidationHostConfig,
  type DocumentValidationInput,
  type DocumentValidationPort,
  type PortResult,
} from '../ports/index.js';
import { DocumentIsolation, resolveIsolationLimits } from '../ports/document-isolation.js';
import { DEFAULT_ISOLATION_LIMITS } from '../ports/index.js';
import { succeed } from '../ports/result.js';
import { confineExistingPath, readConfinedFile } from '../ports/workspace-confinement.js';

/** Procesos lanzados de verdad, con sus argumentos. `executable` y `launch` permiten simular que no se pueden lanzar. */
const probe = vi.hoisted(() => {
  const state: {
    launched: { child: ChildProcess; args: readonly string[]; options: import('node:child_process').SpawnOptions }[];
    executable: string | null;
    launch: (() => ChildProcess) | null;
  } = { launched: [], executable: null, launch: null };
  return state;
});
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const spawn = (command: string, args: string[], options: import('node:child_process').SpawnOptions): ChildProcess => {
    const child = probe.launch?.() ?? actual.spawn(probe.executable ?? command, args, options);
    probe.launched.push({ child, args, options });
    return child;
  };
  return { ...actual, spawn };
});

const mcpDir = fileURLToPath(new URL('../../', import.meta.url));
const childEntry = fileURLToPath(new URL('../ports/document-evaluation-child.ts', import.meta.url));

let base: string;
let workspace: string;
const ports: DocumentValidationPort[] = [];
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'qap-ports-isolation-'));
  workspace = join(base, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'a.csv'), 'id,total\n1,10\n');
  probe.launched.length = 0;
  probe.executable = null;
  probe.launch = null;
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(ports.splice(0).map((port) => port.close()));
  const survivors = probe.launched.filter(({ child }) => isAlive(child.pid));
  // Limpiar antes de comprobar: un caso fallido no debe dejar procesos ni carpetas.
  for (const { child } of survivors) ChildProcess.prototype.kill.call(child, 'SIGKILL');
  rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  expect(survivors).toEqual([]);
});

function isAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function open(isolation: Partial<DocumentIsolationLimits> = {}, options: { entry?: string; limits?: DocumentValidationHostConfig['limits'] } = {}): DocumentValidationPort {
  const { documentValidation } = createCapabilityPorts(
    { workspaceRoot: workspace, documentValidation: { isolation, ...(options.limits ? { limits: options.limits } : {}) } },
    options.entry ? { documentEvaluatorEntry: options.entry } : {},
  );
  ports.push(documentValidation);
  return documentValidation;
}

function unwrap(result: PortResult<DocumentValidation, string>): DocumentValidation {
  if (!result.ok) throw new Error(`${result.failure.code}: ${result.failure.message}`);
  return result.value;
}

const CSV: DocumentValidationInput = { path: 'a.csv', kind: 'csv', assertions: [{ id: 'x', type: 'sheet.cell', cell: 'A2', equals: '1' }] };

/** Temporizadores armados y no cancelados desde la llamada, por su duración. */
function trackTimers(): { armed: (milliseconds: number) => number; pending: (milliseconds: number) => number } {
  const armed = vi.spyOn(globalThis, 'setTimeout');
  const cleared = vi.spyOn(globalThis, 'clearTimeout');
  const own = (milliseconds: number): unknown[] => armed.mock.results.filter((_, index) => armed.mock.calls[index][1] === milliseconds).map(({ value }) => value);
  return {
    armed: (milliseconds) => own(milliseconds).length,
    pending: (milliseconds) => own(milliseconds).filter((timer) => !cleared.mock.calls.some(([other]) => other === timer)).length,
  };
}

/** Espera real, también con los temporizadores simulados. */
async function until(condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (condition()) return;
    await delay(10);
  }
  throw new Error(`no llegó a cumplirse: ${what}`);
}

/** Mayor retraso de un temporizador de 10 ms de este proceso mientras dura `task`. */
async function measure<T>(task: () => Promise<T>): Promise<{ value: T; elapsedMs: number; lagMs: number }> {
  let lagMs = 0;
  let last = performance.now();
  const ticker = setInterval(() => {
    const now = performance.now();
    lagMs = Math.max(lagMs, now - last - 10);
    last = now;
  }, 10);
  const start = performance.now();
  const value = await task();
  const elapsedMs = performance.now() - start;
  await delay(15);
  clearInterval(ticker);
  return { value, elapsedMs, lagMs };
}

// --- Documentos -------------------------------------------------------------------------------------------

const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1');

function stream(dict: string, data: string | Buffer): Buffer {
  const body = deflateSync(data, { level: 9 });
  return Buffer.concat([latin1(`<< ${dict} /Filter /FlateDecode /Length ${body.length} >>\nstream\n`), body, latin1('\nendstream')]);
}

function classicPdf(objects: readonly (string | Buffer)[]): Buffer {
  const parts = [latin1('%PDF-1.7\n')];
  let length = parts[0].length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((object, index) => {
    xref += `${String(length).padStart(10, '0')} 00000 n \n`;
    const part = Buffer.concat([latin1(`${index + 1} 0 obj\n`), typeof object === 'string' ? latin1(object) : object, latin1('\nendobj\n')]);
    parts.push(part);
    length += part.length;
  });
  parts.push(latin1(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}

const PAGE_TREE = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'];

const textPdf = (text: string): Buffer => classicPdf([
  ...PAGE_TREE, stream('', `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`),
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
]);

/** `a` seguida de U+16D67 `characters` veces: NFC nativo, cuadrático y no interrumpible. Unos 2 KB. */
function normalizationPdf(characters: number): Buffer {
  const utf16 = (text: string): string => Buffer.from(text, 'utf16le').swap16().toString('hex');
  const cmap = `begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange
2 beginbfchar <0001> <${utf16('a')}> <0002> <${utf16('\u{16D67}'.repeat(120))}> endbfchar endcmap`;
  const shows = Array.from({ length: Math.ceil(characters / 240 / 5_000) }, () => `<${'0002'.repeat(5_000)}> Tj`);
  return classicPdf([
    ...PAGE_TREE, stream('', `BT /F1 1 Tf <0001> Tj ${shows.join('\n')} ET`),
    '<< /Type /Font /Subtype /Type0 /BaseFont /A /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /A /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 >>',
    stream('', cmap),
  ]);
}

/**
 * Agota un heap de 512 MB sin que el estimador del validador lo advierta: 110 cadenas de 1 MB que comparten un
 * mismo texto comprimido, 1,3 M de arrays cortos y 60 formularios anidados que retienen sus operandos. Unos 45 KB.
 */
function memoryPdf(): Buffer {
  const nested = `${'['.repeat(60)}1${']'.repeat(60)}`;
  const forms = 60;
  const strings = Array.from({ length: 110 }, (_, index) => 100 + index);
  const bodies = {
    catalog: '<</Type/Catalog/Pages 2 0 R/OCProperties<</D<</OFF 21 0 R>>>>>>',
    pages: '<</Type/Pages/Count 1/Kids[10 0 R]>>',
    page: '<</Type/Page/Contents 11 0 R/Resources 20 0 R>>',
    resources: `<</XObject<<${Array.from({ length: forms + 1 }, (_, index) => `/X${index} ${1_000 + index} 0 R`).join('')}>>>>`,
    hidden: `[99 0 R ${strings.map((num) => `${num} 0 R`).join(' ')}]`,
    text: `(${'a'.repeat(1_000_000)})`,
    arrays: `[${nested.repeat(21_833)}]`,
  };
  const packed: [number, keyof typeof bodies][] = [
    [1, 'catalog'], [2, 'pages'], [10, 'page'], [20, 'resources'], [21, 'hidden'], [99, 'arrays'],
    ...strings.map((num): [number, 'text'] => [num, 'text']),
  ];
  const operands = `1.1 Tc 1.2 Tw 1.3 TL 1.4 Ts 33.3 Tz ${'q 1.1 0 0 1 0 0 cm '.repeat(6_000)} ${'/ab'.repeat(9_000)} [${nested.repeat(100)}]`;
  const container = 1_000 + forms + 1;
  const xref = container + 1;
  const parts: Buffer[] = [];
  const offsets = new Map<number, number>();
  let length = 0;
  const add = (part: Buffer): void => {
    parts.push(part);
    length += part.length;
  };
  const addStream = (num: number, dict: string, data: string | Buffer): void => {
    offsets.set(num, length);
    add(Buffer.concat([latin1(`${num} 0 obj\n`), stream(dict, data), latin1('\nendobj\n')]));
  };
  add(latin1('%PDF-1.7\n'));
  addStream(11, '', '/X0 Do');
  for (let index = 0; index < forms; index += 1) addStream(1_000 + index, '/Subtype /Form', `${operands} /X${index + 1} Do`);
  addStream(1_000 + forms, '/Subtype /Form', ' ');
  let body = '';
  const positions = new Map<string, number>();
  for (const [name, text] of Object.entries(bodies)) {
    positions.set(name, body.length);
    body += `${text}\n`;
  }
  const index = packed.map(([num, name]) => `${num} ${positions.get(name) ?? 0} `).join('');
  addStream(container, `/Type /ObjStm /N ${packed.length} /First ${index.length}`, index + body);
  const rows = Buffer.alloc((xref + 1) * 8);
  offsets.set(xref, length);
  for (const [num, offset] of offsets) {
    rows.writeUInt8(1, num * 8);
    rows.writeUInt32BE(offset, num * 8 + 1);
  }
  packed.forEach(([num], position) => {
    rows.writeUInt8(2, num * 8);
    rows.writeUInt32BE(container, num * 8 + 1);
    rows.writeUIntBE(position, num * 8 + 5, 3);
  });
  const start = length;
  addStream(xref, `/Type /XRef /Size ${xref + 1} /W [1 4 3] /Root 1 0 R`, rows);
  add(latin1(`startxref\n${start}\n%%EOF\n`));
  return Buffer.concat(parts);
}

function xlsx(total: number, formula = false): Buffer {
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packages = 'http://schemas.openxmlformats.org/package/2006';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const files = {
    '[Content_Types].xml': `<Types xmlns="${packages}/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${packages}/relationships"><Relationship Id="r1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="Ventas" sheetId="1" r:id="r1"/></sheets>${formula ? '<calcPr fullCalcOnLoad="1"/>' : ''}</workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packages}/relationships"><Relationship Id="r1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData><row r="1"><c r="A1">${formula ? '<f>1+1</f>' : ''}<v>${total}</v></c></row></sheetData></worksheet>`,
  };
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const [name, data] = [Buffer.from(path), Buffer.from(text)];
    const common = Buffer.alloc(26); // de "versión necesaria" a "longitud del campo extra", sin comprimir
    common.writeUInt16LE(20, 0);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([latin1('PK\x03\x04'), common, name, data]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    centrals.push(Buffer.concat([latin1('PK\x01\x02\x14\x00'), common, tail, name]));
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(centrals.length, 8);
  end.writeUInt16LE(centrals.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// --- Hijos falsos -----------------------------------------------------------------------------------------

/** Respuesta correcta para `CSV`, tal como la da el hijo real; los hijos falsos la alteran. */
async function goodReply(): Promise<{ evidence: string; verdicts: string }> {
  const value = unwrap(await open().validate(CSV));
  probe.launched.length = 0;
  return { evidence: value.evidence.json, verdicts: JSON.stringify([value.qap, ...value.assertions.map(({ qap }) => qap)]) };
}

function frame(evidence: string, verdicts: string): string {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(Buffer.byteLength(evidence), 0);
  header.writeUInt32BE(Buffer.byteLength(verdicts), 4);
  return Buffer.concat([header, Buffer.from(evidence), Buffer.from(verdicts)]).toString('base64');
}

let fakes = 0;
function fakeChild(source: string): string {
  const entry = join(base, `hijo-${(fakes += 1)}.mjs`);
  writeFileSync(entry, `import fs from 'node:fs';\nconst reply = (base64) => fs.writeSync(1, Buffer.from(base64, 'base64'));\n${source}\n`);
  return entry;
}
const HANG = 'setInterval(() => {}, 1000);';

describe('aislamiento de la evaluación de documentos', () => {
  describe('camino feliz con el hijo real', () => {
    const cases: [string, Buffer, DocumentValidationInput, DocumentValidationInput][] = [
      ['PDF', textPdf('Total 42'),
        { path: 'd', kind: 'pdf', assertions: [{ id: 't', type: 'pdf.textContains', text: 'Total 42' }] },
        { path: 'd', kind: 'pdf', assertions: [{ id: 't', type: 'pdf.textContains', text: 'Total 43' }] }],
      ['XLSX', xlsx(42),
        { path: 'd', kind: 'xlsx', assertions: [{ id: 't', type: 'sheet.cell', sheet: 'Ventas', cell: 'A1', equals: 42 }] },
        { path: 'd', kind: 'xlsx', assertions: [{ id: 't', type: 'sheet.cell', sheet: 'Ventas', cell: 'A1', equals: 43 }] }],
      ['CSV', Buffer.from('id;ñ\n1;€\n'),
        { path: 'd', kind: 'csv', csv: { delimiter: ';' }, assertions: [{ id: 't', type: 'sheet.cell', cell: 'B2', equals: '€' }] },
        { path: 'd', kind: 'csv', csv: { delimiter: ';' }, assertions: [{ id: 't', type: 'sheet.cell', cell: 'B2', equals: '$' }] }],
    ];
    it.each(cases)('%s: PASS y FAIL, con la misma evidencia que la librería', async (_name, bytes, passing, failing) => {
      writeFileSync(join(workspace, 'd'), bytes);
      const port = open();
      for (const [input, verdict] of [[passing, 'PASS'], [failing, 'FAIL']] as const) {
        const result = unwrap(await port.validate(input));
        expect(result).toMatchObject({ verdict, qap: { step: { status: verdict } }, assertions: [{ id: 't', verdict, qap: { step: { status: verdict } } }] });
        const { path, ...rest } = input;
        const request: DocumentValidationRequest = { ...rest, name: path };
        expect(result.evidence.json).toBe(serializeEvidence(validateDocument(bytes, request)));
        expect(result.evidence.sha256).toBe(createHash('sha256').update(result.evidence.json).digest('hex'));
      }
      expect(probe.launched).toHaveLength(2);
    });

    it('solo el host decide si se confía en la caché de fórmulas', async () => {
      writeFileSync(join(workspace, 'f.xlsx'), xlsx(2, true));
      const input = {
        path: 'f.xlsx', kind: 'xlsx' as const, xlsx: { trustStaleFormulaCache: true },
        assertions: [{ type: 'sheet.cell' as const, cell: 'A1', equals: 2 }],
      };
      expect(unwrap(await open().validate(input))).toMatchObject({ verdict: 'INDETERMINATE', code: 'FORMULA_CACHE_STALE' });
      const { documentValidation } = createCapabilityPorts({ workspaceRoot: workspace, documentValidation: { trustStaleFormulaCache: true } });
      expect(unwrap(await documentValidation.validate(input)).verdict).toBe('PASS');
    });

    it('no deja procesos, tuberías ni temporizadores', async () => {
      const count = (kind: string): number => process.getActiveResourcesInfo().filter((name) => name === kind).length;
      await vi.waitFor(() => expect(count('ProcessWrap')).toBe(0)); // los del caso anterior, ya muertos, tardan un turno en cerrarse
      const pipes = count('PipeWrap');
      const timers = trackTimers();
      const port = open({ timeoutMs: 60_000 });
      expect(unwrap(await port.validate(CSV)).verdict).toBe('PASS');
      expect(await open({ timeoutMs: 300 }, { entry: fakeChild(HANG) }).validate(CSV)).toMatchObject({ ok: false });
      await nextTurn();
      await nextTurn();
      expect(count('ProcessWrap')).toBe(0);
      expect(count('PipeWrap')).toBeLessThanOrEqual(pipes);
      // Plazo de cada llamada y espera de gracia de la segunda, que la muerte del hijo hace innecesaria.
      for (const milliseconds of [60_000, 300, 5_000]) {
        expect([timers.armed(milliseconds), timers.pending(milliseconds)], String(milliseconds)).toEqual([1, 0]);
      }
    });
  });

  describe('documentos hostiles', () => {
    it('tiempo: mata una normalización nativa no interrumpible sin bloquear este proceso', async () => {
      const bytes = normalizationPdf(1_600_000);
      expect(bytes.length).toBeLessThan(5_000);
      writeFileSync(join(workspace, 'n.pdf'), bytes);
      const port = open({ timeoutMs: 2_000 });
      const { value, elapsedMs, lagMs } = await measure(() =>
        port.validate({ path: 'n.pdf', kind: 'pdf', assertions: [{ type: 'pdf.textContains', text: 'zq' }] }));
      expect(value).toEqual({
        ok: false,
        failure: { code: 'document_evaluation_timeout', message: 'La evaluación superó 2000 ms y se terminó.', details: { timeoutMs: 2_000, terminated: true } },
      });
      expect(isAlive(probe.launched[0].child.pid)).toBe(false);
      expect(elapsedMs).toBeGreaterThanOrEqual(1_990);
      expect(elapsedMs).toBeLessThan(2_750);
      expect(lagMs).toBeLessThan(150);
    }, 15_000);

    it('memoria: un hijo que agota su heap no arrastra a este proceso', async () => {
      const bytes = memoryPdf();
      expect(bytes.length).toBeLessThan(60_000);
      writeFileSync(join(workspace, 'm.pdf'), bytes);
      // Sin el plazo del validador, para que en una máquina lenta no se adelante al agotamiento del heap.
      const port = open({ timeoutMs: 40_000 }, { limits: { maxEvaluationMs: 0 } });
      const { value, lagMs } = await measure(() =>
        port.validate({ path: 'm.pdf', kind: 'pdf', assertions: [{ type: 'pdf.textAbsent', text: 'undefined' }] }));
      expect(value).toMatchObject({ ok: false, failure: { code: 'document_evaluation_crashed', details: { maxHeapMb: 512 } } });
      expect(isAlive(probe.launched[0].child.pid)).toBe(false);
      expect(lagMs).toBeLessThan(150);
    }, 45_000);

    it('memoria: el agotamiento gradual del heap se identifica como tal', async () => {
      writeFileSync(join(workspace, 'g.csv'), 'a,b,c,d,e,f,g,h\n'.repeat(120_000));
      const port = open({ timeoutMs: 30_000, maxHeapMb: 32 }, { limits: { maxEvaluationMs: 0 } });
      expect(await port.validate({ path: 'g.csv', kind: 'csv', assertions: [{ type: 'csv.wellFormed' }] })).toMatchObject({
        ok: false, failure: { code: 'document_evaluation_crashed', details: { cause: 'memory', maxHeapMb: 32, exitCode: 71 } },
      });
    }, 35_000);
  });

  describe('un hijo que no termina limpiamente nunca da veredicto', () => {
    it('distingue caída, respuesta inválida y evaluador ausente', async () => {
      const { evidence, verdicts } = await goodReply();
      const good = frame(evidence, verdicts);
      const altered = (change: (json: string) => string): string => {
        const next = change(evidence);
        expect(next).not.toBe(evidence);
        return `reply('${frame(next, verdicts)}')`;
      };
      const crashed = 'document_evaluation_crashed';
      const invalid = 'document_evaluation_output_invalid';
      const scenarios: [string, string, string, Record<string, unknown>][] = [
        ['sale con código 3', 'process.exit(3)', crashed, { cause: 'exit', exitCode: 3 }],
        ['PASS correcto pero código 1', `reply('${good}'); process.exit(1)`, crashed, { cause: 'exit', exitCode: 1 }],
        ['sin memoria', 'process.exit(71)', crashed, { cause: 'memory' }],
        ['muere a mitad', `reply('${good}'); process.kill(process.pid, 'SIGKILL')`, crashed, { cause: 'exit' }],
        ['sin evaluador', 'process.exit(70)', 'document_isolation_unavailable', { cause: 'evaluator_missing' }],
        ['sin salida', '', invalid, { cause: 'truncated' }],
        ['truncada', `fs.writeSync(1, Buffer.from('${good}', 'base64').subarray(0, -1))`, invalid, { cause: 'truncated' }],
        ['con bytes de más', `reply('${good}'); fs.writeSync(1, 'x')`, invalid, { cause: 'malformed' }],
        ['texto suelto', "fs.writeSync(1, 'esto no es una respuesta')", invalid, { cause: 'truncated' }],
        ['no es JSON', `reply('${frame('{', verdicts)}')`, invalid, { cause: 'malformed' }],
        ['UTF-8 inválido', "fs.writeSync(1, Buffer.from([0, 0, 0, 1, 0, 0, 0, 0, 255]))", invalid, { cause: 'malformed' }],
        ['recuento incoherente', altered((json) => json.replace('"PASS": 1', '"PASS": 2')), invalid, { cause: 'malformed' }],
        ['aserción FAIL con agregado PASS', altered((json) => json.replace('"verdict": "PASS"', '"verdict": "FAIL"')), invalid, { cause: 'malformed' }],
        ['veredicto desconocido', altered((json) => json.replaceAll('"PASS"', '"OK"')), invalid, { cause: 'malformed' }],
        ['otro documento', altered((json) => json.replace('"a.csv"', '"b.csv"')), invalid, { cause: 'malformed' }],
        ['otro tamaño', altered((json) => json.replace(/"sizeBytes": \d+/, '"sizeBytes": 1')), invalid, { cause: 'malformed' }],
        ['sin veredictos de QAP', `reply('${frame(evidence, '[]')}')`, invalid, { cause: 'malformed' }],
        ['veredicto de QAP contradictorio', `reply('${frame(evidence, verdicts.replace('"PASS"', '"FAIL"'))}')`, invalid, { cause: 'malformed' }],
      ];
      const port = (entry: string): DocumentValidationPort => open({}, { entry });
      expect(await port(fakeChild(`reply('${good}')`)).validate(CSV)).toMatchObject({ ok: true, value: { verdict: 'PASS' } });
      for (const [name, source, code, details] of scenarios) {
        expect(await port(fakeChild(source)).validate(CSV), name).toMatchObject({ ok: false, failure: { code, details } });
      }
    }, 30_000);

    it('aplica los topes y longitudes justos', async () => {
      const { evidence, verdicts } = await goodReply();
      const size = 8 + Buffer.byteLength(evidence) + Buffer.byteLength(verdicts);
      const good = fakeChild(`reply('${frame(evidence, verdicts)}')`);
      expect(await open({ maxOutputBytes: size }, { entry: good }).validate(CSV)).toMatchObject({ ok: true });
      expect(await open({ maxOutputBytes: size - 1 }, { entry: good }).validate(CSV)).toMatchObject({ ok: false, failure: { details: { cause: 'too_large' } } });
      const malformed = { ok: false, failure: { code: 'document_evaluation_output_invalid', details: { cause: 'malformed' } } };
      // Un espacio final no estropea el JSON: solo lo delata la longitud.
      expect(await open({}, { entry: fakeChild(`reply('${frame(evidence, verdicts)}'); fs.writeSync(1, ' ')`) }).validate(CSV)).toMatchObject(malformed);
      // Una cabecera sola está completa: anuncia dos partes vacías.
      expect(await open({}, { entry: fakeChild('fs.writeSync(1, Buffer.alloc(8))') }).validate(CSV)).toMatchObject(malformed);
    }, 15_000);

    it('la causa de la evidencia llega al resultado y a lo no decidido', async () => {
      const value = unwrap(await open().validate({ ...CSV, assertions: [{ id: 'mal', type: 'sheet.cell', cell: 'no-es-celda', equals: '1' }] }));
      const evidence = JSON.parse(value.evidence.json) as Pick<typeof value, 'verdict' | 'code' | 'reason' | 'counts' | 'assertions'>;
      const [{ id, verdict, code, reason }] = evidence.assertions;
      expect([value.verdict, value.code, value.reason, value.counts]).toEqual([evidence.verdict, evidence.code, evidence.reason, evidence.counts]);
      expect(value.unresolved).toEqual([{ id, verdict, code, reason }]);
      expect([typeof value.reason, typeof reason]).toEqual(['string', 'string']);
    });

    it('cada fallo lleva su mensaje y sus detalles', async () => {
      const outcome = async (body: string, limits: Parameters<typeof open>[0] = {}): Promise<unknown> => {
        const result = await open(limits, { entry: fakeChild(body) }).validate(CSV);
        return result.ok ? result : result.failure;
      };
      expect(await outcome(HANG, { timeoutMs: 400 })).toEqual({
        code: 'document_evaluation_timeout', message: 'La evaluación superó 400 ms y se terminó.', details: { timeoutMs: 400, terminated: true },
      });
      expect(await outcome(`fs.writeSync(1, Buffer.alloc(100)); ${HANG}`, { maxOutputBytes: 50 })).toEqual({
        code: 'document_evaluation_output_invalid', message: 'La respuesta de la evaluación supera 50 bytes.',
        details: { cause: 'too_large', maxOutputBytes: 50, terminated: true },
      });
      const crashed = { code: 'document_evaluation_crashed', message: 'El proceso de evaluación agotó su memoria o terminó de forma anómala.' };
      expect(await outcome('process.exit(3)')).toEqual({ ...crashed, details: { cause: 'exit', maxHeapMb: 512, exitCode: 3, signal: '' } });
      expect(await outcome('process.exit(71)')).toEqual({ ...crashed, details: { cause: 'memory', maxHeapMb: 512, exitCode: 71, signal: '' } });
      expect(await outcome('process.exit(70)')).toEqual({
        code: 'document_isolation_unavailable', message: 'No se puede aislar la evaluación del documento; no se evalúa.', details: { cause: 'evaluator_missing' },
      });
      // Sin cabecera completa, y con una que anuncia más de lo que llega.
      for (const body of ['', 'fs.writeSync(1, Buffer.alloc(7))', 'fs.writeSync(1, Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 65]))']) {
        expect(await outcome(body), body).toEqual({
          code: 'document_evaluation_output_invalid', message: 'La respuesta del proceso de evaluación no es válida.', details: { cause: 'truncated' },
        });
      }
      const closed = open();
      await closed.close();
      expect(await closed.validate(CSV)).toEqual({ ok: false, failure: { code: 'document_evaluation_closed', message: 'La validación de documentos está cerrada.' } });
    }, 15_000);

    it('informa de la señal que terminó al hijo', async () => {
      const call = open({}, { entry: fakeChild(HANG) }).validate(CSV);
      await until(() => probe.launched.length === 1, 'hijo lanzado');
      probe.launched[0].child.kill('SIGKILL');
      expect(await call).toMatchObject({ ok: false, failure: { code: 'document_evaluation_crashed', details: { cause: 'exit', exitCode: -1, signal: 'SIGKILL' } } });
    });

    it('corta una respuesta mayor que el tope y un PASS seguido de cuelgue', async () => {
      const { evidence, verdicts } = await goodReply();
      const flood = fakeChild("const block = Buffer.alloc(65536, 'x'); const more = () => process.stdout.write(block, more); more();");
      expect(await open({ maxOutputBytes: 1_000_000 }, { entry: flood }).validate(CSV)).toMatchObject({
        ok: false, failure: { code: 'document_evaluation_output_invalid', details: { cause: 'too_large', maxOutputBytes: 1_000_000, terminated: true } },
      });
      const stuck = fakeChild(`reply('${frame(evidence, verdicts)}'); ${HANG}`);
      expect(await open({ timeoutMs: 500 }, { entry: stuck }).validate(CSV))
        .toMatchObject({ ok: false, failure: { code: 'document_evaluation_timeout' } });
    }, 15_000);

    it('un error en los flujos o en el propio proceso no es una excepción', async () => {
      const during = async (entry: string, action: (child: ChildProcess) => void) => {
        probe.launched.length = 0;
        const call = open({ timeoutMs: 800 }, { entry }).validate(CSV);
        await vi.waitFor(() => expect(probe.launched).toHaveLength(1));
        const { child } = probe.launched[0];
        action(child);
        const result = await call;
        expect(isAlive(child.pid)).toBe(false);
        // Lo que llegue cuando la llamada ya se ha resuelto tampoco puede escapar, ni volver a armar la espera de gracia.
        const timers = (): number => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
        const before = timers();
        for (const target of [child, child.stdin, child.stdout]) target?.emit('error', new Error('tardío'));
        expect(timers()).toBe(before);
        return result;
      };
      const hang = fakeChild(HANG);
      expect(await during(fakeChild('process.exit(3)'), () => undefined)).toMatchObject({ ok: false, failure: { code: 'document_evaluation_crashed' } });
      expect(await during(hang, (child) => child.stdout?.destroy(new Error('lectura'))))
        .toMatchObject({ ok: false, failure: { code: 'document_evaluation_output_invalid', details: { cause: 'unreadable' } } });
      expect(await during(hang, (child) => child.stdin?.destroy(new Error('escritura'))))
        .toMatchObject({ ok: false, failure: { code: 'document_evaluation_timeout' } });
      expect(await during(hang, (child) => child.emit('error', new Error('kill EPERM'))))
        .toMatchObject({ ok: false, failure: { code: 'document_evaluation_timeout' } });
    }, 15_000);
  });

  describe('fallo cerrado', () => {
    it('sin la entrada del hijo no se evalúa ni se lanza nada', async () => {
      expect(await open({}, { entry: join(base, 'no-existe.js') }).validate(CSV)).toEqual({
        ok: false,
        failure: { code: 'document_isolation_unavailable', message: 'No se puede aislar la evaluación del documento; no se evalúa.', details: { cause: 'entry_missing' } },
      });
      expect(probe.launched).toEqual([]);
    });

    it('si el hijo no encuentra el validador, tampoco', async () => {
      const entry = join(base, 'document-evaluation-child.ts'); // el hijo real, donde `@qap/document-validator` no se resuelve
      copyFileSync(childEntry, entry);
      expect(await open({}, { entry }).validate(CSV))
        .toMatchObject({ ok: false, failure: { code: 'document_isolation_unavailable', details: { cause: 'evaluator_missing' } } });
    });

    it('si el proceso no se puede lanzar, tampoco', async () => {
      probe.executable = join(base, 'no-hay-node.exe');
      const port = open({ maxConcurrent: 1, maxQueued: 0 });
      for (let attempt = 0; attempt < 2; attempt += 1) { // el segundo intento acredita que se devolvió el turno
        expect(await port.validate(CSV)).toMatchObject({ ok: false, failure: { code: 'document_isolation_unavailable', details: { cause: 'ENOENT' } } });
      }
    });

    it('si el lanzamiento lanza una excepción, tampoco, y se devuelve el turno', async () => {
      const port = open({ maxConcurrent: 1, maxQueued: 0 });
      probe.launch = () => {
        throw Object.assign(new Error('spawn UNKNOWN'), { code: 'UNKNOWN' });
      };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await port.validate(CSV)).toMatchObject({ ok: false, failure: { code: 'document_isolation_unavailable', details: { cause: 'UNKNOWN' } } });
      }
      probe.launch = null;
      probe.executable = join(base, 'no-es-un-programa.exe'); // en Windows, spawn lanza de verdad
      writeFileSync(probe.executable, 'texto');
      expect(await port.validate(CSV)).toMatchObject({ ok: false, failure: { code: 'document_isolation_unavailable' } });
    });

    it('un lanzamiento fallido del que solo llega el error devuelve el turno', async () => {
      const port = open({ maxConcurrent: 1, maxQueued: 0 });
      probe.launch = () => {
        const child = new ChildProcess(); // sin pid ni 'close', que Node no garantiza
        setImmediate(() => child.emit('error', Object.assign(new Error('spawn'), { code: 'EMFILE' })));
        return child;
      };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await port.validate(CSV)).toMatchObject({ ok: false, failure: { code: 'document_isolation_unavailable', details: { cause: 'EMFILE' } } });
      }
    });

    it('fija los topes por defecto y los rangos admisibles', () => {
      expect(DEFAULT_ISOLATION_LIMITS).toEqual({ timeoutMs: 10_000, maxHeapMb: 512, maxOutputBytes: 8_388_608, maxConcurrent: 2, maxQueued: 8 });
      expect(resolveIsolationLimits(undefined)).toEqual(DEFAULT_ISOLATION_LIMITS);
      const ranges = { timeoutMs: [1, 600_000], maxHeapMb: [32, 8_192], maxOutputBytes: [1, 67_108_864], maxConcurrent: [1, 16], maxQueued: [0, 1_000] };
      for (const [key, [minimum, maximum]] of Object.entries(ranges)) {
        for (const value of [minimum, maximum]) expect(resolveIsolationLimits({ [key]: value }), `${key}=${value}`).toEqual({ ...DEFAULT_ISOLATION_LIMITS, [key]: value });
        for (const value of [minimum - 1, maximum + 1, minimum + 0.5, String(minimum), null]) expect(resolveIsolationLimits({ [key]: value }), `${key}=${value}`).toBeNull();
      }
    });

    it('un límite del host mal configurado lo declara el validador', async () => {
      for (const maxFileBytes of [0, 1.5, -1, Number.NaN]) {
        expect(unwrap(await open({}, { limits: { maxFileBytes } }).validate(CSV)), String(maxFileBytes)).toMatchObject({ verdict: 'ERROR', code: 'OPTIONS_INVALID' });
      }
      expect(await open({}, { limits: { maxFileBytes: 1 } }).validate(CSV)).toMatchObject({ ok: false, failure: { code: 'file_too_large', details: { maxBytes: 1 } } });
      expect(unwrap(await open({}, { limits: { maxFileBytes: undefined, maxCells: undefined } }).validate(CSV)).verdict).toBe('PASS');
    });

    it('unos topes inválidos dejan la capacidad no disponible', async () => {
      const invalid: Partial<DocumentIsolationLimits>[] = [
        { timeoutMs: 0 }, { timeoutMs: Number.NaN }, { timeoutMs: 2 ** 31 }, { maxHeapMb: 1.5 }, { maxConcurrent: 0 }, { maxQueued: -1 }, { maxOutputBytes: Infinity },
      ];
      for (const isolation of invalid) {
        expect(await open(isolation).validate(CSV), JSON.stringify(isolation))
          .toEqual({
            ok: false,
            failure: {
              code: 'capability_unavailable', capability: 'document_validation', reason: 'invalid_configuration',
              message: 'Los límites de documentos o los topes de aislamiento no son válidos.',
            },
          });
      }
      const configs = ['{"isolation":{"desconocido":1}}', '{"limits":{"maxCells":"5"}}'].map((json) => JSON.parse(json) as DocumentValidationHostConfig);
      for (const documentValidation of configs) {
        expect(createCapabilityPorts({ workspaceRoot: workspace, documentValidation }).availability.document_validation)
          .toMatchObject({ available: false, failure: { reason: 'invalid_configuration' } });
      }
      expect(createCapabilityPorts({ workspaceRoot: 'relativa', documentValidation: {} }).availability.document_validation)
        .toMatchObject({ available: false, failure: { reason: 'invalid_configuration' } });
    });
  });

  describe('concurrencia y cierre', () => {
    it('respeta el tope, encola hasta el límite y rechaza lo que no cabe', async () => {
      const port = open({ timeoutMs: 700, maxConcurrent: 2, maxQueued: 1 }, { entry: fakeChild(HANG) });
      let peak = 0;
      const sampler = setInterval(() => {
        peak = Math.max(peak, probe.launched.filter(({ child }) => isAlive(child.pid)).length);
      }, 20);
      const results = await Promise.all(Array.from({ length: 4 }, () => port.validate(CSV)));
      clearInterval(sampler);
      expect(results.map((result) => (result.ok ? 'ok' : result.failure.code)).sort()).toEqual([
        'document_evaluation_queue_full', 'document_evaluation_timeout', 'document_evaluation_timeout', 'document_evaluation_timeout',
      ]);
      expect(probe.launched).toHaveLength(3);
      expect(peak).toBe(2);
    });

    it('evalúa en paralelo sin mezclar resultados', async () => {
      const port = open();
      const results = await Promise.all(Array.from({ length: 6 }, (_, index) => {
        writeFileSync(join(workspace, `${index}.csv`), `id\n${index}\n`);
        return port.validate({ path: `${index}.csv`, kind: 'csv', assertions: [{ type: 'sheet.cell', cell: 'A2', equals: index % 2 ? 'otro' : String(index) }] });
      }));
      expect(results.map((result) => [unwrap(result).workspacePath, unwrap(result).verdict]))
        .toEqual(Array.from({ length: 6 }, (_, index) => [`${index}.csv`, index % 2 ? 'FAIL' : 'PASS']));
    }, 15_000);

    /** Lanza una evaluación cuyo hijo no muere cuando se le ordena. Los temporizadores del puerto los mueve la prueba. */
    async function unkillable(port: DocumentValidationPort): Promise<{ call: ReturnType<DocumentValidationPort['validate']>; child: ChildProcess; kill: () => void }> {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const call = port.validate(CSV);
      await until(() => probe.launched.length === 1, 'hijo lanzado');
      const { child } = probe.launched[0];
      child.kill = () => false;
      return { call, child, kill: () => ChildProcess.prototype.kill.call(child, 'SIGKILL') };
    }

    it('si el sistema no confirma la muerte, la llamada se resuelve pero el turno sigue ocupado', async () => {
      const port = open({ timeoutMs: 300, maxConcurrent: 1, maxQueued: 0 }, { entry: fakeChild(HANG) });
      const { call, child, kill } = await unkillable(port);
      vi.advanceTimersByTime(300);
      // Se pierde el canal en los dos sentidos: ni el hijo cree que lo esperan ni se acumula lo que envíe.
      expect([child.stdin?.destroyed, child.stdout?.destroyed]).toEqual([true, true]);
      const closing = port.close(); // una segunda orden no cambia la causa ni alarga la espera
      vi.advanceTimersByTime(4_999);
      expect(await Promise.race([call, delay(50, 'pendiente')])).toBe('pendiente');
      vi.advanceTimersByTime(1);
      expect(await call).toMatchObject({ ok: false, failure: { code: 'document_evaluation_timeout', details: { terminated: false } } });
      await closing; // tampoco cerrar espera para siempre
      expect(isAlive(child.pid)).toBe(true);
      kill();
      await until(() => !isAlive(child.pid), 'hijo muerto');
    }, 20_000);

    it('un hijo que no muere retiene su turno hasta que desaparece', async () => {
      const port = open({ timeoutMs: 300, maxConcurrent: 1, maxQueued: 0 }, { entry: fakeChild(HANG) });
      const { call, kill } = await unkillable(port);
      vi.advanceTimersByTime(300);
      vi.advanceTimersByTime(5_000);
      await call;
      expect(await port.validate(CSV)).toEqual({
        ok: false,
        failure: { code: 'document_evaluation_queue_full', message: 'Hay demasiadas evaluaciones de documentos en curso.', details: { maxConcurrent: 1, maxQueued: 0 } },
      });
      vi.useRealTimers();
      kill();
      await vi.waitFor(async () => expect(await port.validate(CSV)).toMatchObject({ ok: false, failure: { code: 'document_evaluation_timeout' } }), { timeout: 5_000 });
      expect(probe.launched).toHaveLength(2);
    }, 20_000);

    it('si no se puede matar al hijo real, perder el canal basta', async () => {
      writeFileSync(join(workspace, 'n.pdf'), normalizationPdf(1_600_000));
      const call = open({ timeoutMs: 1_500 }).validate({ path: 'n.pdf', kind: 'pdf', assertions: [{ type: 'pdf.textContains', text: 'zq' }] });
      await until(() => probe.launched.length === 1, 'hijo lanzado');
      probe.launched[0].child.kill = () => false;
      expect(await call).toMatchObject({ ok: false, failure: { code: 'document_evaluation_timeout', details: { terminated: true } } });
    }, 15_000);

    it('no retiene nada de las evaluaciones terminadas', async () => {
      const isolation = new DocumentIsolation(DEFAULT_ISOLATION_LIMITS, fakeChild('process.exit(3)'));
      const input = { request: Buffer.from('{}'), document: Buffer.alloc(0) };
      await Promise.all([1, 2, 3].map(() => isolation.evaluate(async () => succeed(input))));
      expect(Reflect.get(isolation, 'stops')).toHaveProperty('size', 0); // cada orden de parada retiene la respuesta entera
      await isolation.close();
    });

    it('cerrar espera a todos los hijos, no al primero que muera', async () => {
      const port = open({}, { entry: fakeChild(HANG) });
      const calls = [port.validate(CSV), port.validate(CSV)];
      await until(() => probe.launched.length === 2, 'dos hijos lanzados');
      const [first, last] = probe.launched.map(({ child }) => child);
      last.kill = () => false;
      let closed = false;
      const closing = port.close().then(() => {
        closed = true;
      });
      await Promise.race(calls); // el orden de lanzamiento no tiene por qué ser el de las llamadas
      await delay(100);
      expect([isAlive(first.pid), isAlive(last.pid), closed]).toEqual([false, true, false]);
      ChildProcess.prototype.kill.call(last, 'SIGKILL');
      await closing;
      await Promise.all(calls);
      expect(isAlive(last.pid)).toBe(false);
    }, 15_000);

    it('varios cierres a la vez terminan todos, sin temporizadores pendientes', async () => {
      const port = open({}, { entry: fakeChild(HANG) });
      const call = port.validate(CSV);
      await until(() => probe.launched.length === 1, 'hijo lanzado');
      const timers = trackTimers();
      await Promise.all([port.close(), port.close()]);
      await call;
      expect([timers.armed(5_000), timers.pending(5_000)]).toEqual([3, 0]); // la gracia del hijo y una por cierre
      const { documentValidation } = createCapabilityPorts({});
      await documentValidation.close(); // sin configurar no hay nada que cerrar
    });

    it('cerrar no termina hasta que el hijo ha desaparecido', async () => {
      const port = open({}, { entry: fakeChild(HANG) });
      const call = port.validate(CSV);
      await vi.waitFor(() => expect(probe.launched).toHaveLength(1));
      const { child } = probe.launched[0];
      const kill = child.kill.bind(child);
      child.kill = () => {
        setTimeout(() => kill('SIGKILL'), 300);
        return true;
      };
      await port.close();
      expect(isAlive(child.pid)).toBe(false);
      expect(await call).toMatchObject({ ok: false, failure: { code: 'document_evaluation_closed' } });
    });

    it('cerrar mata lo que está en curso, descarta la cola y rechaza lo posterior', async () => {
      const port = open({ maxConcurrent: 2 }, { entry: fakeChild(HANG) });
      const calls = Array.from({ length: 3 }, () => port.validate(CSV));
      await vi.waitFor(() => expect(probe.launched).toHaveLength(2));
      await port.close();
      expect(probe.launched.map(({ child }) => isAlive(child.pid))).toEqual([false, false]);
      const closed = { ok: false, failure: { code: 'document_evaluation_closed', message: 'La validación de documentos está cerrada.' } };
      expect(await Promise.all(calls)).toEqual([closed, closed, closed]);
      expect(await port.validate(CSV)).toEqual(closed);
      await port.close();
      expect(probe.launched).toHaveLength(2);
    });
  });

  describe('lo que se decide en el padre, sin lanzar el hijo', () => {
    it('ruta ajena, archivo demasiado grande y ruta que no es un archivo', async () => {
      writeFileSync(join(base, 'fuera.csv'), 'id\n1\n');
      mkdirSync(join(workspace, 'carpeta'));
      writeFileSync(join(workspace, 'enorme.csv'), '');
      truncateSync(join(workspace, 'enorme.csv'), DEFAULT_LIMITS.maxFileBytes + 1);
      const port = open();
      expect(await port.validate({ ...CSV, path: '../fuera.csv' })).toMatchObject({ ok: false, failure: { code: 'path_outside_workspace' } });
      expect(await port.validate({ ...CSV, path: 'carpeta' })).toMatchObject({ ok: false, failure: { code: 'file_unreadable' } });
      expect(await port.validate({ ...CSV, path: 'enorme.csv' })).toMatchObject({
        ok: false, failure: { code: 'file_too_large', details: { sizeBytes: DEFAULT_LIMITS.maxFileBytes + 1, maxBytes: DEFAULT_LIMITS.maxFileBytes } },
      });
      expect(probe.launched).toEqual([]);
    });

    it('un directorio cambiado por un enlace entre la comprobación y la lectura no se sigue', async () => {
      mkdirSync(join(workspace, 'sub'));
      mkdirSync(join(base, 'ajeno'));
      writeFileSync(join(workspace, 'sub', 'x.csv'), 'dentro');
      writeFileSync(join(base, 'ajeno', 'x.csv'), 'secreto');
      const confined = await confineExistingPath(workspace, 'sub/x.csv');
      if (!confined.ok) throw new Error(confined.failure.code);
      const read = await readConfinedFile(workspace, confined.value.realPath, 100);
      expect(read.ok && read.value.toString()).toBe('dentro');
      renameSync(join(workspace, 'sub'), join(workspace, 'antes'));
      symlinkSync(join(base, 'ajeno'), join(workspace, 'sub'), 'junction');
      expect(await readConfinedFile(workspace, confined.value.realPath, 100)).toMatchObject({ ok: false });
    });

    it('ninguna entrada rechaza la promesa', async () => {
      const port = open();
      const throwing = { get path(): string { throw new Error('acceso'); } };
      const revoked = Proxy.revocable({}, {});
      revoked.revoke();
      const hidden = Object.defineProperty({ ...CSV }, 'csv', { value: { delimiter: ';' }, enumerable: false });
      for (const input of [null, undefined, 5, 'a.csv', [], () => 1, { ...CSV, path: undefined }, { ...CSV, kind: undefined }, { ...CSV, assertions: undefined }, throwing, revoked.proxy, new Proxy(CSV, {}), hidden]) {
        expect(await port.validate(input as DocumentValidationInput)).toEqual({
          ok: false, failure: { code: 'document_request_invalid', message: 'La solicitud debe ser JSON puro, de tamaño razonable y sin claves desconocidas.' },
        });
      }
      for (const input of [{}, { ...CSV, path: 5 }]) {
        expect(await port.validate(input as DocumentValidationInput)).toMatchObject({ ok: false, failure: { code: 'path_invalid' } });
      }
      expect(probe.launched).toEqual([]);
    });

    it('una clave de primer nivel desconocida, o csv sin valor o en otro tipo, se rechaza; limits y xlsx se ignoran', async () => {
      const port = open();
      for (const extra of [{ now: 1 }, { name: 'otro' }, { desconocida: null }, { csv: undefined }, { kind: 'pdf', csv: {} }, { kind: 'xlsx', csv: {} }]) {
        expect(await port.validate({ ...CSV, ...extra } as DocumentValidationInput), JSON.stringify(extra))
          .toMatchObject({ ok: false, failure: { code: 'document_request_invalid' } });
      }
      expect(probe.launched).toEqual([]);
      const ignored = { ...CSV, limits: { maxCells: 1, desconocido: 1 }, xlsx: { desconocido: 1 } };
      expect(unwrap(await port.validate(ignored)).verdict).toBe('PASS');
      const unknownKind: unknown = { ...CSV, kind: 'docx' };
      expect(unwrap(await port.validate(unknownKind as DocumentValidationInput))).toMatchObject({ verdict: 'ERROR', code: 'OPTIONS_INVALID' });
    });

    it('cambiar la solicitud después de enviarla no tiene efecto', async () => {
      const assertion = { type: 'sheet.cell' as const, cell: 'A2', equals: '1' };
      const call = open().validate({ path: 'a.csv', kind: 'csv', assertions: [assertion] });
      assertion.equals = 'otro';
      expect(unwrap(await call).verdict).toBe('PASS');
    });
  });

  describe('la solicitud significa lo mismo que en el validador', () => {
    const cell = (extra: object = {}): object => ({ type: 'sheet.cell', cell: 'A2', equals: '1', ...extra });
    const cyclic: Record<string, unknown> = { ...cell() };
    cyclic.self = cyclic;
    let deep: unknown = 1;
    for (let level = 0; level < 100; level += 1) deep = [deep];
    class Custom {
      type = 'sheet.cell';
      cell = 'A2';
      equals = '1';
    }

    const unfaithful: [string, unknown][] = [
      // Las primeras son ERROR en el validador y, si se perdieran por el camino, PASS a través del puerto.
      ['clave desconocida undefined', [cell({ desconocida: undefined })]],
      ['clave conocida undefined', [cell({ sheet: undefined })]],
      ['propiedad no enumerable', [Object.defineProperty(cell(), 'dateEquals', { value: 'x', enumerable: false })]],
      ['clave simbólica', [cell({ [Symbol('s')]: 1 })]],
      ['propiedad calculada', [Object.defineProperty(cell(), 'equals', { get: () => '1', enumerable: true })]],
      ['valor heredado', [Object.assign(Object.create({ equals: '1' }) as object, { type: 'sheet.cell', cell: 'A2' })]],
      ['instancia de clase', [new Custom()]],
      ['toJSON', [cell({ equals: 'otro', toJSON: () => cell() })]],
      ['NaN', [cell({ equals: Number.NaN })]],
      ['Infinity', [cell({ equals: Infinity })]],
      ['bigint', [cell({ equals: 1n })]],
      ['función', [cell({ equals: () => '1' })]],
      ['RegExp', [cell({ equals: /1/ })]],
      ['Date', [cell({ equals: new Date(0) })]],
      ['Map', [cell({ equals: new Map() })]],
      ['objeto envoltorio', [cell({ equals: Object('1') as unknown })]],
      ['cíclica', [cyclic]],
      ['demasiado profunda', [cell({ equals: deep })]],
      ['demasiado grande', [cell({ equals: 'x'.repeat(5_000_000) })]],
      ['demasiados valores', [cell({ equals: Array.from({ length: 60_000 }, () => 1) })]],
      ['Proxy', [new Proxy(cell(), {})]],
      ['hueco en la lista', Object.assign([], { 1: cell() })],
      ['undefined en la lista', [undefined, cell()]],
      ['lista con propiedades', Object.assign([cell()], { extra: 1 })],
      ['subclase de Array', new (class extends Array<unknown> {})(cell())],
      ['sin lista', undefined],
    ];
    it.each(unfaithful)('rechaza lo que JSON alteraría: %s', async (_name, assertions) => {
      expect(await open().validate({ path: 'a.csv', kind: 'csv', assertions } as DocumentValidationInput))
        .toMatchObject({ ok: false, failure: { code: 'document_request_invalid' } });
      expect(probe.launched).toEqual([]);
    });

    it('y lo que acepta da la misma evidencia, byte a byte', async () => {
      const bytes = xlsx(0);
      writeFileSync(join(workspace, 'cero.xlsx'), bytes);
      const at = (extra: object): object => ({ type: 'sheet.cell', cell: 'A1', ...extra });
      const requests: unknown[] = [
        [at({ equals: 0 })], [at({ equals: -0 })], [{ type: 'sheet.number', cell: 'A1', equals: -0 }], [at({ equals: null })], [at({ cell: 'B1', equals: null })],
        [at({ equals: false })], [at({ equals: '0' })], [at({ equals: '\ud800' })], [at({ equals: 0, desconocida: 1 })], [at({ equals: 0, desconocida: null })],
        [JSON.parse('{"type":"sheet.cell","cell":"A1","equals":0,"__proto__":{"a":1}}')], [Object.assign(Object.create(null) as object, at({ equals: 0 }))],
        [at({ id: 'a', equals: 0 }), at({ id: 'a', equals: 0 })], [null], [[]], ['texto'], [], {}, null, 5,
        [{ type: 'sheet.schema', headerRow: 0, columns: [{ column: 'A', type: 'number', min: 0 }] }], [{ type: 'sheet.names', names: ['Ventas'] }],
      ];
      const port = open({ maxConcurrent: 3, maxQueued: 100 });
      const verdicts = await Promise.all(requests.map(async (assertions) => {
        const request = { kind: 'xlsx', assertions };
        const direct = validateDocument(bytes, { ...request, name: 'cero.xlsx' } as DocumentValidationRequest);
        const result = unwrap(await port.validate({ ...request, path: 'cero.xlsx' } as DocumentValidationInput));
        expect(result.evidence.json, JSON.stringify(assertions)).toBe(serializeEvidence(direct));
        return result.verdict;
      }));
      expect(new Set(verdicts)).toEqual(new Set(['PASS', 'FAIL', 'INDETERMINATE', 'ERROR']));
    }, 30_000);
  });

  describe('proceso hijo', () => {
    it('no recibe por línea de comandos ni por entorno nada del llamador, del documento ni del usuario', async () => {
      const dump = join(base, 'entorno.json');
      const entry = fakeChild(`const header = Buffer.alloc(12);
fs.readSync(0, header);
fs.writeFileSync(new URL('./entorno.json', import.meta.url), JSON.stringify({ env: process.env, argv: process.argv.slice(2), deadline: header.readUInt32BE(0) }));`);
      vi.stubEnv('QAP_SECRETO', 'no-debe-salir');
      vi.stubEnv('NODE_OPTIONS', '--no-warnings');
      await open({}, { entry }).validate(CSV);
      vi.unstubAllEnvs();
      expect(existsSync(dump)).toBe(true);
      const { env, argv, deadline } = JSON.parse(readFileSync(dump, 'utf8')) as { env: Record<string, string>; argv: string[]; deadline: number };
      expect(deadline).toBe(11_000); // el plazo por defecto y un segundo de margen para que mate el padre
      expect(argv).toEqual([]);
      const present = Object.entries(env).filter(([, value]) => value !== '').map(([name]) => name.toUpperCase()).sort();
      expect(process.platform === 'win32' ? present : []).toEqual(process.platform === 'win32' ? ['SYSTEMDRIVE', 'SYSTEMROOT', 'WINDIR'] : present);
      expect(present).not.toContain('QAP_SECRETO');
      expect(present).not.toContain('NODE_OPTIONS');
      expect(probe.launched).toMatchObject([{
        args: ['--max-old-space-size=512', entry],
        // stderr ignorado: lo que escriba el hijo no llega al del host. Directorio propio: no retiene el del host.
        options: { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: dirname(entry) },
      }]);
      await open().validate(CSV);
      expect(probe.launched[1].args).toEqual(['--max-old-space-size=512', '--experimental-strip-types', '--no-warnings', childEntry]);
    });

    it('muere si el HOST muere, aunque esté dentro de una llamada nativa', async () => {
      writeFileSync(join(workspace, 'n.pdf'), normalizationPdf(1_600_000));
      const host = `
import childProcess from 'node:child_process';
import module from 'node:module';
const { spawn } = childProcess;
childProcess.spawn = (...args) => { const child = spawn(...args); console.log(child.pid); return child; };
module.syncBuiltinESMExports();
module.registerHooks({ resolve: (specifier, context, next) => next(
  context.parentURL?.includes('/src/ports/') && specifier.startsWith('.') ? specifier.replace(/\\.js$/, '.ts') : specifier, context) });
const { createCapabilityPorts } = await import('./src/ports/index.ts');
await createCapabilityPorts({ workspaceRoot: ${JSON.stringify(workspace)}, documentValidation: { isolation: { timeoutMs: 60000 } } })
  .documentValidation.validate({ path: 'n.pdf', kind: 'pdf', assertions: [{ type: 'pdf.textContains', text: 'zq' }] });
`;
      const parent = spawnMocked(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', host], {
        cwd: mcpDir, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      });
      const pid = await new Promise<number>((resolve, fail) => {
        parent.stdout?.once('data', (chunk: Buffer) => resolve(Number(chunk.toString())));
        parent.once('exit', () => fail(new Error('el HOST de prueba terminó antes de lanzar el hijo')));
      });
      await delay(1_500);
      expect(isAlive(pid)).toBe(true);
      parent.kill('SIGKILL');
      await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 3_000 });
    }, 20_000);

    /** El hijo real, sin el puerto: este proceso sigue vivo y no lo mata. */
    function launchDirectly(deadlineMs: number, request: string, document: Buffer, declaredBytes = document.length, pieces = 0): { child: ChildProcess; ended: Promise<number | null>; output: () => number } {
      const header = Buffer.alloc(12);
      header.writeUInt32BE(deadlineMs, 0);
      header.writeUInt32BE(Buffer.byteLength(request), 4);
      header.writeUInt32BE(declaredBytes, 8);
      const child = spawnMocked(process.execPath, ['--experimental-strip-types', '--no-warnings', childEntry], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      let received = 0;
      child.stdout?.on('data', (chunk: Buffer) => {
        received += chunk.length;
      });
      child.stdin?.on('error', () => undefined);
      const message = Buffer.concat([header, Buffer.from(request), document]);
      if (pieces === 0) child.stdin?.write(message);
      else void (async () => {
        for (let start = 0; start < message.length; start += pieces) {
          child.stdin?.write(message.subarray(start, start + pieces));
          await delay(start === 0 ? 1_000 : 20); // el primer trozo llega solo, con el hijo ya arrancado
        }
      })();
      return { child, ended: new Promise((resolve) => child.once('close', resolve)), output: () => received };
    }
    const SLOW = JSON.stringify({ kind: 'pdf', assertions: [{ type: 'pdf.textContains', text: 'zq' }] });

    it('se mata solo al vencer su propio plazo si el HOST no lo hace', async () => {
      const { ended, output } = launchDirectly(1_500, SLOW, normalizationPdf(1_600_000));
      expect(await ended).not.toBe(0);
      expect(output()).toBe(0);
    }, 15_000);

    it('muere si se cierra el canal, con el HOST vivo y una llamada nativa en curso', async () => {
      const { child, ended, output } = launchDirectly(60_000, SLOW, normalizationPdf(1_600_000));
      await delay(1_500);
      expect(isAlive(child.pid)).toBe(true);
      const start = performance.now();
      child.stdin?.end();
      await vi.waitFor(() => expect(isAlive(child.pid)).toBe(false), { timeout: 4_000 });
      expect(performance.now() - start).toBeLessThan(4_000);
      expect(await ended).not.toBe(0);
      expect(output()).toBe(0);
    }, 15_000);

    it('reúne una petición que llega a trozos, también la cabecera', async () => {
      const request = JSON.stringify({ kind: 'csv', assertions: [] });
      const { ended, output } = launchDirectly(30_000, request, Buffer.from('id\n1\n'), undefined, 7);
      expect(await ended).toBe(0);
      expect(output()).toBeGreaterThan(8);
    }, 15_000);

    it('no responde a una petición con bytes de más ni a una que no es JSON', async () => {
      const csv = Buffer.from('id\n1\n');
      const surplus = launchDirectly(10_000, SLOW, csv, csv.length - 1);
      const malformed = launchDirectly(10_000, '{', csv);
      expect(await surplus.ended).not.toBe(0);
      expect(await malformed.ended).toBe(1); // una excepción del evaluador no se confunde con falta de memoria (71)
      expect([surplus.output(), malformed.output()]).toEqual([0, 0]);
    }, 15_000);
  });
});
