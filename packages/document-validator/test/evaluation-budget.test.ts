import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_LIMITS,
  extractPdfText,
  readCsv,
  readXlsx,
  validateCsv,
  validateDocument,
  validatePdf,
  validateXlsx,
  type DocumentEvidence,
  type DocumentValidationRequest,
} from '../src/index.js';

import { simplePdf } from './helpers/pdf-builder.js';
import { buildXlsx, inlineRows } from './helpers/xlsx-builder.js';

const EXPIRED = 'LIMIT_EVALUATION_TIME';
/** Lecturas del reloj que hace al menos una lectura de documento de los usados aquí. */
const MINIMUM_READS = 3;
const YEAR = 365 * 24 * 3_600_000;

/** Reloj en cero que salta un año en la lectura `expiresAt` (la 0 fija el plazo). Devuelve cuántas hubo. */
function fakeClock(expiresAt: number): () => number {
  let reads = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (reads++ >= expiresAt ? YEAR : 0));
  return () => reads;
}

/** Lecturas en las que hacer vencer el plazo: las primeras, las últimas y unas 50 repartidas; todas, si son pocas. */
function samples(reads: number): number[] {
  const step = Math.max(1, Math.floor(reads / 50));
  return Array.from({ length: Math.max(0, reads - 1) }, (_, i) => i + 1).filter((at) => at <= 15 || at >= reads - 15 || at % step === 0);
}

function during<T>(expiresAt: number, task: () => T): { result: T; reads: number } {
  const reads = fakeClock(expiresAt);
  try {
    return { result: task(), reads: reads() };
  } finally {
    vi.restoreAllMocks();
  }
}

afterEach(() => vi.restoreAllMocks());

const lines = (page: number, count: number): string[] => Array.from({ length: count }, (_, i) => `Pagina ${page} linea ${i}: el informe recoge el importe de cada cliente`);
const pdf = simplePdf(...Array.from({ length: 30 }, (_, i) => lines(i + 1, 40)));
const table = (rows: number): (string | number)[][] => [['id', 'nombre'], ...Array.from({ length: rows }, (_, i) => [i + 1, `Cliente ${i + 1}`])];
const xlsx = buildXlsx({ sheets: [{ name: 'S', rows: inlineRows(table(800)) }] });
const csv = Buffer.from(table(2_000).map((row) => row.join(',')).join('\n'));

const schema = { type: 'sheet.schema', columns: [{ header: 'id', type: 'integer', unique: true }, { header: 'nombre', type: 'string' }] } as const;
const REQUESTS: readonly [string, Buffer, DocumentValidationRequest, () => { ok: boolean }][] = [
  [
    'PDF',
    pdf,
    {
      kind: 'pdf',
      assertions: [
        { type: 'pdf.textContains', text: 'Pagina 30 linea 39' },
        { type: 'pdf.textAbsent', text: 'undefined' },
        { type: 'pdf.textOrder', texts: ['Pagina 1 ', 'Pagina 30 '] },
        { type: 'pdf.textMatches', pattern: 'cada\\s+cliente' },
        { type: 'pdf.pageCount', equals: 31 },
      ],
    },
    () => extractPdfText(pdf),
  ],
  ['XLSX', xlsx, { kind: 'xlsx', assertions: [{ type: 'sheet.noFormulaErrors' }, schema, { type: 'sheet.cell', cell: 'A2', equals: 7 }] }, () => readXlsx(xlsx)],
  ['CSV', csv, { kind: 'csv', assertions: [{ type: 'csv.wellFormed' }, schema, { type: 'sheet.cell', cell: 'B2', equals: 'x' }] }, () => readCsv(csv)],
];

function expectExpired(evidence: DocumentEvidence): void {
  expect(evidence).toMatchObject({ verdict: 'ERROR', code: EXPIRED });
  for (const assertion of evidence.assertions) expect(assertion).toMatchObject({ verdict: 'ERROR', code: EXPIRED });
}

describe('plazo de una llamada', () => {
  it.each(REQUESTS)('%s: venza cuando venza, todo es ERROR; si no vence, el resultado no cambia', (_, content, request, read) => {
    const complete = validateDocument(content, request);
    expect(complete.verdict).toBe('FAIL'); // hay una aserción falsa: un corte no puede dejarla en FAIL ni dejar las demás en PASS

    const reading = during(Infinity, read).reads;
    const whole = during(Infinity, () => validateDocument(content, request));
    expect(whole.result).toEqual(complete);
    // El reloj se consulta durante la lectura y, además, al menos una vez por aserción.
    expect(reading).toBeGreaterThan(MINIMUM_READS);
    expect(whole.reads).toBeGreaterThanOrEqual(reading + request.assertions.length);

    // La última lectura es posterior a construir la evidencia.
    for (const at of samples(whole.reads)) expectExpired(during(at, () => validateDocument(content, request)).result);
    expect(during(whole.reads, () => validateDocument(content, request)).result).toEqual(complete);
  }, 60_000);

  it.each(REQUESTS)('%s: la lectura sin aserciones también está bajo el plazo', (_, __, ___, read) => {
    const { reads } = during(Infinity, read);
    expect(reads).toBeGreaterThan(MINIMUM_READS);
    for (const at of samples(reads)) expect(during(at, read).result).toMatchObject({ ok: false, error: { code: EXPIRED } });
  }, 60_000);

  it.each(REQUESTS)('%s: con 0 el plazo queda desactivado', (_, content, request) => {
    const limits = { maxEvaluationMs: 0 };
    expect(during(1, () => validateDocument(content, { ...request, limits })).result).toEqual(validateDocument(content, request));
  });

  it('vence con el reloj real durante la lectura y la llamada siguiente empieza de cero', () => {
    const limits = { maxEvaluationMs: 1 };
    const large = Buffer.from('a,b\n'.repeat(200_000));
    const start = performance.now();
    expectExpired(validateCsv(large, { assertions: [{ type: 'csv.wellFormed' }], limits }));
    expect(performance.now() - start).toBeLessThan(2_000);
    expect(validateCsv(Buffer.from('a'), { assertions: [{ type: 'csv.wellFormed' }] }).verdict).toBe('PASS');
  });

  it('una regex que agota el tiempo que quedaba cuenta como plazo; con su propio tope, como regex', () => {
    const request = (limits: object): object => ({ kind: 'csv', assertions: [{ type: 'sheet.schema', headerRow: 0, columns: [{ column: 'A', type: 'regex', pattern: '^(a+)+$' }] }], limits });
    const run = (limits: object): DocumentEvidence => validateDocument(Buffer.from(`${'a'.repeat(40)}!`), request(limits) as DocumentValidationRequest);
    expectExpired(run({ maxEvaluationMs: 150 }));
    expect(run({ regexTimeoutMs: 50 })).toMatchObject({ verdict: 'ERROR', code: 'REGEX_TIMEOUT' });
  });

  it('rechaza valores inválidos y solo el plazo admite 0', () => {
    const code = (limits: object): string | null => validateCsv(Buffer.from('a'), { assertions: [{ type: 'csv.wellFormed' }], limits }).code;
    expect(code({ maxEvaluationMs: -1 })).toBe('OPTIONS_INVALID');
    expect(code({ maxMemoryBytes: 0 })).toBe('OPTIONS_INVALID');
    expect(DEFAULT_LIMITS).toMatchObject({ maxEvaluationMs: 5_000, maxMemoryBytes: 256 * 1024 * 1024 });
  });
});

describe('memoria estimada de una llamada', () => {
  it.each(REQUESTS)('%s: excederla es ERROR, siempre en el mismo punto', (_, content, request) => {
    const run = (maxMemoryBytes: number): DocumentEvidence => validateDocument(content, { ...request, limits: { maxMemoryBytes } });
    const evidence = run(20_000);
    expect(evidence).toMatchObject({ verdict: 'ERROR', code: 'LIMIT_MEMORY' });
    expect(run(20_000)).toEqual(evidence);
    expect(run(50_000_000).verdict).toBe('FAIL');
  });
});

describe('documentos grandes pero legítimos, con los límites por defecto', () => {
  it('PDF de 200 páginas de texto', () => {
    const report = simplePdf(...Array.from({ length: 200 }, (_, i) => lines(i + 1, 40)));
    const evidence = validatePdf(report, {
      assertions: [
        { type: 'pdf.pageCount', equals: 200 },
        { type: 'pdf.textContains', text: 'Pagina 200 linea 39' },
        { type: 'pdf.textMatches', pattern: 'Pagina 150 linea \\d+' },
        ...Array.from({ length: 50 }, (_, i) => ({ type: 'pdf.textAbsent', text: `ausente ${i}` }) as const),
      ],
    });
    expect(evidence).toMatchObject({ verdict: 'PASS', code: null });
  }, 20_000);

  it('XLSX de 50 000 filas', () => {
    const evidence = validateXlsx(buildXlsx({ sheets: [{ name: 'S', rows: inlineRows(table(50_000)) }] }), {
      assertions: [{ type: 'sheet.dimensions', rows: { equals: 50_001 } }, { type: 'sheet.noFormulaErrors' }, schema],
    });
    expect(evidence).toMatchObject({ verdict: 'PASS', code: null });
  }, 20_000);

  it('CSV de 100 000 filas', () => {
    const evidence = validateCsv(Buffer.from(table(100_000).map((row) => row.join(',')).join('\n')), { assertions: [{ type: 'csv.wellFormed' }, schema] });
    expect(evidence).toMatchObject({ verdict: 'PASS', code: null });
  }, 20_000);
});
