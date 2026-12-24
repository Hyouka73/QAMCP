import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { StepExecutionVerdict } from '@qap/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  aggregateVerdicts,
  DEFAULT_LIMITS,
  ENGINE,
  serializeEvidence,
  toQapVerdicts,
  validateCsv,
  validateDocument,
  validateDocumentFile,
  validatePdf,
  type DocumentValidationRequest,
  type DocumentVerdict,
} from '../src/index.js';

import { simplePdf } from './helpers/pdf-builder.js';

const root = fileURLToPath(new URL('..', import.meta.url));

describe('agregación de veredictos', () => {
  it.each<[DocumentVerdict[], DocumentVerdict]>([
    [[], 'INDETERMINATE'],
    [['PASS'], 'PASS'],
    [['PASS', 'INDETERMINATE'], 'INDETERMINATE'],
    [['PASS', 'INDETERMINATE', 'ERROR'], 'ERROR'],
    [['ERROR', 'INDETERMINATE', 'FAIL', 'PASS'], 'FAIL'],
  ])('%j → %s', (verdicts, expected) => {
    expect(aggregateVerdicts(verdicts)).toBe(expected);
  });

  it('cero aserciones es INDETERMINATE con motivo, nunca PASS', () => {
    expect(validateCsv(Buffer.from('a'), { assertions: [] })).toMatchObject({
      verdict: 'INDETERMINATE',
      code: 'NO_ASSERTIONS',
      reason: 'No se definió ninguna aserción: no hay nada que acreditar',
      counts: { PASS: 0, FAIL: 0, INDETERMINATE: 0, ERROR: 0 },
    });
  });

  it('un documento ilegible es ERROR aun sin aserciones', () => {
    expect(validatePdf(Buffer.from('x'), { assertions: [] })).toMatchObject({ verdict: 'ERROR', code: 'PDF_HEADER_MISSING' });
  });

  it('aísla los fallos: una aserción inválida no impide evaluar las demás', () => {
    const evidence = validateCsv(Buffer.from('a'), {
      assertions: [
        { id: 'mala', type: 'sheet.cell', cell: '??', equals: 'a' },
        { id: 'buena', type: 'sheet.cell', cell: 'A1', equals: 'a' },
        { id: 'buena', type: 'sheet.cell', cell: 'A1', equals: 'b' },
      ],
    });
    expect(evidence.assertions.map(({ id, verdict, code }) => [id, verdict, code])).toEqual([
      ['mala', 'ERROR', 'ASSERTION_INVALID'],
      ['buena', 'PASS', null],
      ['buena', 'ERROR', 'ASSERTION_DUPLICATE_ID'],
    ]);
    expect(evidence).toMatchObject({ verdict: 'ERROR', code: 'ASSERTION_INVALID', counts: { PASS: 1, ERROR: 2 } });
  });
});

describe('mapeo a los contratos de @qap/shared', () => {
  const map = (verdict: DocumentVerdict): ReturnType<typeof toQapVerdicts> =>
    toQapVerdicts({ verdict, code: verdict === 'PASS' ? null : 'SCOPE_EMPTY', reason: verdict === 'PASS' ? null : 'motivo' });

  it('proyecta cada eje sin convertir nada incompleto en PASS', () => {
    expect(map('PASS')).toEqual({ step: { status: 'PASS' }, epistemic: { verdict: 'pass' } });
    expect(map('FAIL')).toEqual({ step: { status: 'FAIL', message: 'SCOPE_EMPTY: motivo' }, epistemic: { verdict: 'fail' } });
    expect(map('ERROR')).toEqual({
      step: { status: 'technical_error', message: 'SCOPE_EMPTY: motivo' },
      epistemic: { verdict: 'indeterminate', indeterminacy_reason: 'technical_error: SCOPE_EMPTY: motivo' },
    });
    expect(map('INDETERMINATE')).toEqual({
      step: { status: 'not_run', message: 'SCOPE_EMPTY: motivo' },
      epistemic: { verdict: 'indeterminate', indeterminacy_reason: 'SCOPE_EMPTY: motivo' },
    });
    const status: StepExecutionVerdict = map('ERROR').step.status;
    expect(status).toBe('technical_error');
  });

  it('acepta directamente la evidencia agregada', () => {
    expect(toQapVerdicts(validateCsv(Buffer.from('a'), { assertions: [] })).epistemic.verdict).toBe('indeterminate');
  });
});

describe('evidencia', () => {
  const pdf = simplePdf(['Hola']);
  const run = (): string =>
    serializeEvidence(validatePdf(pdf, { name: 'reporte.pdf', assertions: [{ id: 'a', type: 'pdf.textContains', text: 'Hola' }] }));

  it('es byte-idéntica entre ejecuciones y no lleva marca de tiempo', () => {
    expect(run()).toBe(run());
    expect(JSON.parse(run())).toEqual({
      schemaVersion: 1,
      engine: { name: '@qap/document-validator', version: '2.3.0' },
      document: { kind: 'pdf', name: 'reporte.pdf', sha256: createHash('sha256').update(pdf).digest('hex'), sizeBytes: pdf.length },
      verdict: 'PASS',
      code: null,
      reason: null,
      counts: { PASS: 1, FAIL: 0, INDETERMINATE: 0, ERROR: 0 },
      issues: [],
      assertions: [
        { id: 'a', type: 'pdf.textContains', verdict: 'PASS', expected: 'Hola', actual: { found: true }, location: { page: 1 }, code: null, reason: null },
      ],
    });
  });

  it('no depende del orden de las propiedades de la definición', () => {
    const one = validateCsv(Buffer.from('a'), { assertions: [{ type: 'sheet.dimensions', rows: { min: 1, max: 2 } }] });
    const two = validateCsv(Buffer.from('a'), { assertions: [{ rows: { max: 2, min: 1 }, type: 'sheet.dimensions' }] });
    expect(serializeEvidence(one)).toBe(serializeEvidence(two));
  });

  it('solo incluye generatedAt con reloj inyectado', () => {
    const evidence = validatePdf(pdf, { assertions: [], now: () => new Date(0) });
    expect(evidence.generatedAt).toBe('1970-01-01T00:00:00.000Z');
  });

  it('la versión del motor coincide con package.json', () => {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; version: string };
    expect(ENGINE).toEqual({ name: manifest.name, version: manifest.version });
  });
});

describe('entradas inválidas en tiempo de ejecución', () => {
  /** Simula una solicitud JSON externa, sin garantías de tipo. */
  const external = (json: string): DocumentValidationRequest => JSON.parse(json) as DocumentValidationRequest;
  const run = (json: string): [string, string | null] => {
    const { verdict, code } = validateDocument(Buffer.from('a'), external(json));
    return [verdict, code];
  };

  it.each([
    ['null', 'OPTIONS_INVALID'],
    ['{"kind":"docx","assertions":[]}', 'OPTIONS_INVALID'],
    ['{"kind":"csv"}', 'ASSERTION_INVALID'],
    ['{"kind":"csv","assertions":[null]}', 'ASSERTION_INVALID'],
    ['{"kind":"csv","assertions":[{"type":"pdf.pageCount","equals":1}]}', 'ASSERTION_INVALID'],
    ['{"kind":"csv","assertions":[],"limits":{"maxCells":0}}', 'OPTIONS_INVALID'],
    ['{"kind":"csv","assertions":[],"limits":{"maxCeldas":5}}', 'OPTIONS_INVALID'],
    ['{"kind":"csv","assertions":[],"csv":{"separator":";"}}', 'OPTIONS_INVALID'],
    ['{"kind":"csv","assertions":[{},{}],"limits":{"maxAssertions":1}}', 'LIMIT_ASSERTIONS'],
  ])('%s → ERROR %s', (json, code) => {
    expect(run(json)).toEqual(['ERROR', code]);
  });

  it('rechaza contenido que no son bytes', () => {
    const content = JSON.parse('"texto"') as Uint8Array;
    expect(validateCsv(content, { assertions: [] })).toMatchObject({ verdict: 'ERROR', code: 'INPUT_INVALID', document: { sha256: null } });
  });

  it('los límites por defecto son inmutables', () => {
    expect(Object.isFrozen(DEFAULT_LIMITS)).toBe(true);
  });
});

describe('validateDocumentFile', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'qap-docval-'));
    await writeFile(join(folder, 'datos.csv'), 'a,b');
  });
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });
  const request: DocumentValidationRequest = { kind: 'csv', assertions: [{ type: 'sheet.dimensions', columns: { equals: 2 } }] };

  it('lee la ruta y registra solo el nombre base', async () => {
    const evidence = await validateDocumentFile(join(folder, 'datos.csv'), request);
    expect(evidence).toMatchObject({ verdict: 'PASS', document: { name: 'datos.csv', sizeBytes: 3 } });
  });

  it('tipifica rutas inexistentes, carpetas y archivos excesivos', async () => {
    const code = async (path: string, limits = {}): Promise<unknown> => {
      const evidence = await validateDocumentFile(path, { ...request, limits });
      return [evidence.verdict, evidence.code, evidence.assertions[0].verdict];
    };
    expect(await code(join(folder, 'nada.csv'))).toEqual(['ERROR', 'FILE_UNREADABLE', 'ERROR']);
    expect(await code(folder)).toEqual(['ERROR', 'FILE_UNREADABLE', 'ERROR']);
    expect(await code(join(folder, 'datos.csv'), { maxFileBytes: 2 })).toEqual(['ERROR', 'LIMIT_FILE_SIZE', 'ERROR']);
  });
});

describe('arquitectura', () => {
  it('no expone servidor MCP, binario propio, red ni escritura en disco', () => {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    expect(manifest['bin']).toBeUndefined();
    expect(Object.keys(manifest['dependencies'] as object)).toEqual(['@qap/shared']);
    const sources = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
    const imports = sources.flatMap((file) =>
      [...readFileSync(join(root, 'src', file), 'utf8').matchAll(/from '([^.'][^']*)'/g)].map((match) => match[1]),
    );
    expect([...new Set(imports)].sort()).toEqual(['@qap/shared', 'node:crypto', 'node:fs/promises', 'node:path', 'node:vm', 'node:zlib']);
  });
});
