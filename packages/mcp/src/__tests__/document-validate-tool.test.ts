import type { ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CapabilityRuntime, type CapabilityOptions } from '../capability-runtime.js';
import type { DocumentValidationHostConfig } from '../ports/index.js';

import { closeAll, connect, eventLog, isAlive, onClose, temporaryDirectory, until, type Reply, type Session } from './fixtures/capability-tools.js';

/** Procesos lanzados de verdad, con sus argumentos. */
const probe = vi.hoisted(() => {
  const state: { launched: { child: ChildProcess; args: readonly string[] }[] } = { launched: [] };
  return state;
});
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const spawn = (command: string, args: string[], options: import('node:child_process').SpawnOptions): ChildProcess => {
    const child = actual.spawn(command, args, options);
    probe.launched.push({ child, args });
    return child;
  };
  return { ...actual, spawn };
});

const TOOL = 'qap_document_validate';
/** Todos los casos que lanzan procesos. */
const SLOW = 30_000;
const INVALID = { code: 'invalid_arguments', message: 'Invalid tool arguments.' };
const VALUE = 'importe-privado-4815';

let base: string;
let workspace: string;
let children = 0;
beforeEach(() => {
  base = temporaryDirectory();
  workspace = join(base, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'a.csv'), 'id,total\n1,10\n');
  probe.launched.length = 0;
});
afterEach(async () => {
  await closeAll();
  // El cierre del servidor no debe dejar procesos.
  expect(probe.launched.filter(({ child }) => isAlive(child.pid))).toEqual([]);
});

// --- Documentos ---------------------------------------------------------------------------------------------

function pdf(text: string): Buffer {
  const content = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let body = '%PDF-1.7\n';
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((object, index) => {
    xref += `${String(body.length).padStart(10, '0')} 00000 n \n`;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  return Buffer.from(`${body}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`, 'latin1');
}

/** Libro mínimo, sin comprimir: hoja `Ventas` con un número en A1. */
function xlsx(total: number): Buffer {
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packages = 'http://schemas.openxmlformats.org/package/2006';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const files = {
    '[Content_Types].xml': `<Types xmlns="${packages}/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${packages}/relationships"><Relationship Id="r1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="Ventas" sheetId="1" r:id="r1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packages}/relationships"><Relationship Id="r1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData><row r="1"><c r="A1"><v>${total}</v></c></row></sheetData></worksheet>`,
  };
  const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1');
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const [name, data] = [Buffer.from(path), Buffer.from(text)];
    const common = Buffer.alloc(26);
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
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(locals.length, 8);
  end.writeUInt16LE(locals.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// --- Configuración ------------------------------------------------------------------------------------------

/** Sustituye al evaluador por otro programa. */
function fakeChild(source: string): string {
  const entry = join(base, `hijo-${(children += 1)}.mjs`);
  writeFileSync(entry, `import fs from 'node:fs';\n${source}\n`);
  return entry;
}
const HANG = 'setInterval(() => {}, 1000);';

const options = (documentValidation?: DocumentValidationHostConfig, entry?: string): CapabilityOptions => ({
  config: documentValidation ? { documentValidation } : {}, dependencies: entry ? { documentEvaluatorEntry: entry } : {},
});
const open = (config?: DocumentValidationHostConfig, entry?: string, managed = false): Promise<Session> => connect([workspace], options(config, entry), managed);

const cell = (equals: string, over: Record<string, unknown> = {}) => ({ id: 'a2', type: 'sheet.cell', cell: 'A2', equals, ...over });
const CSV = { path: 'a.csv', kind: 'csv', assertions: [cell('1')] };
const validate = (session: Session, args: Record<string, unknown> = CSV, root = workspace): Promise<Reply> =>
  session.call(TOOL, { targetPath: root, action: 'validate', ...args });

// --- Casos --------------------------------------------------------------------------------------------------

describe('qap_document_validate: flujo nominal', () => {
  it.each<[string, Buffer, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>]>([
    ['pdf', pdf('Total 42'), { type: 'pdf.textContains', text: 'Total 42' }, { type: 'pdf.textContains', text: 'Total 43' }, {}],
    ['xlsx', xlsx(42), { type: 'sheet.cell', sheet: 'Ventas', cell: 'A1', equals: 42 }, { type: 'sheet.cell', sheet: 'Ventas', cell: 'A1', equals: 43 }, {}],
    ['csv', Buffer.from('id\ttotal\n1\t€\n'), { type: 'sheet.cell', cell: 'B2', equals: '€' }, { type: 'sheet.cell', cell: 'B2', equals: '$' }, { csv: { delimiter: '\t' } }],
  ])('%s: PASS y FAIL sin configuración del operador', async (kind, bytes, passing, failing, extra) => {
    writeFileSync(join(workspace, `d.${kind}`), bytes);
    const session = await open();
    for (const [assertion, verdict] of [[passing, 'PASS'], [failing, 'FAIL']] as const) {
      const { body, isError } = await validate(session, { path: `d.${kind}`, kind, assertions: [{ id: 't', ...assertion }], ...extra });
      expect(isError).toBe(false);
      expect(body).toMatchObject({
        status: 'success', action: 'validate', workspace_path: `d.${kind}`, verdict, counts: { [verdict]: 1 }, qap: { step: { status: verdict } },
        assertions: [{ id: 't', verdict }], unresolved: [], evidence: { sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
      });
      expect(body).not.toHaveProperty('code');
      expect(body.evidence).not.toHaveProperty('json');
    }
  }, SLOW);

  it('la misma llamada da la misma evidencia, también con la ruta absoluta', async () => {
    const session = await open();
    const first = await validate(session);
    expect((await validate(session)).body.evidence).toEqual(first.body.evidence);
    expect((await validate(session, { ...CSV, path: join(workspace, 'a.csv') })).body).toEqual(first.body);
    expect(first.text).not.toContain(base);
  }, SLOW);

  it('INDETERMINATE no es un fallo de la herramienta ni un PASS', async () => {
    writeFileSync(join(workspace, 'vacio.csv'), 'id,total\n');
    const assertions = [{ id: 'filas', type: 'sheet.schema', columns: [{ header: 'id', type: 'integer' }] }];
    expect(await validate(await open(), { path: 'vacio.csv', kind: 'csv', assertions })).toMatchObject({ isError: false, body: {
      status: 'success', verdict: 'INDETERMINATE', verdict_code: 'SCHEMA_NO_DATA_ROWS', unresolved: [{ id: 'filas', verdict: 'INDETERMINATE' }],
    } });
  }, SLOW);

  it('un documento ilegible o una aserción mal formada no se pueden evaluar', async () => {
    writeFileSync(join(workspace, 'roto.pdf'), 'no es un pdf');
    const session = await open();
    expect(await validate(session, { path: 'roto.pdf', kind: 'pdf', assertions: [{ type: 'pdf.pageCount', equals: 1 }] })).toMatchObject({ isError: true, body: {
      status: 'error', category: 'technical_error', code: 'document_not_evaluable', retryable: false, verdict: 'ERROR', verdict_code: 'PDF_HEADER_MISSING', action: 'validate',
    } });
    expect((await validate(session, { ...CSV, assertions: [cell('1', { cell: 'no-es-celda' })] })).body).toMatchObject({ code: 'document_not_evaluable', counts: { ERROR: 1 } });
  }, SLOW);

  it('la bitácora registra la llamada sin el contenido', async () => {
    writeFileSync(join(workspace, 'p.csv'), `id\n${VALUE}\n`);
    const session = await open(undefined, undefined, true);
    await session.call('qap_start', { targetPath: workspace, base_url: 'http://127.0.0.1:9' });
    expect((await validate(session, { path: 'p.csv', kind: 'csv', assertions: [cell(VALUE)] })).body).toMatchObject({ verdict: 'PASS' });
    const { events, text } = eventLog(workspace);
    expect(events.filter(({ tool, result }) => tool === TOOL && result.status === 'success')).toHaveLength(1);
    expect(text).not.toContain(VALUE);
  }, SLOW);
});

describe('qap_document_validate: autorización', () => {
  it('un targetPath no autorizado no lanza ningún proceso', async () => {
    const foreign = join(base, 'ajeno');
    mkdirSync(foreign);
    writeFileSync(join(foreign, 'a.csv'), 'id,total\n1,10\n');
    expect(await validate(await open(), CSV, foreign)).toMatchObject({ isError: true, body: INVALID });
    expect(probe.launched).toEqual([]);
  });
});

describe('qap_document_validate: topes del proceso', () => {
  it('sin configuración, el hijo recibe 512 MB y 10 s', async () => {
    const witness = join(base, 'plazo');
    const entry = fakeChild(`const header = Buffer.alloc(4); fs.readSync(0, header); fs.writeFileSync(${JSON.stringify(witness)}, String(header.readUInt32BE(0))); process.exit(3);`);
    expect((await validate(await open(undefined, entry))).body).toMatchObject({ status: 'error', code: 'document_evaluation_crashed', details: { cause: 'exit', exitCode: 3 } });
    expect(probe.launched).toHaveLength(1);
    expect(probe.launched[0].args[0]).toBe('--max-old-space-size=512');
    // El plazo más el margen con el que el hijo se mata solo.
    expect(readFileSync(witness, 'utf8')).toBe('11000');
  }, SLOW);

  it('un hijo colgado se mata al vencer el plazo', async () => {
    const { body } = await validate(await open({ isolation: { timeoutMs: 300 } }, fakeChild(HANG)));
    expect(body).toMatchObject({ status: 'error', category: 'technical_error', code: 'document_evaluation_timeout', retryable: false, details: { timeoutMs: 300, terminated: true } });
    expect(isAlive(probe.launched[0].child.pid)).toBe(false);
  }, SLOW);

  it('memoria agotada y salida excesiva', async () => {
    expect((await validate(await open({}, fakeChild('process.exit(71)')))).body).toMatchObject({ code: 'document_evaluation_crashed', details: { cause: 'memory' } });
    expect((await validate(await open({ isolation: { maxOutputBytes: 100 } }))).body).toMatchObject({ code: 'document_evaluation_output_invalid', details: { cause: 'too_large' } });
    expect((await validate(await open({}, join(base, 'no-existe.mjs')))).body)
      .toMatchObject({ status: 'blocked', code: 'document_isolation_unavailable', desbloquear_con: { mecanismo: 'local_host' } });
  }, SLOW);

  it.each([['plazo', { timeoutMs: 10_001 }], ['heap', { maxHeapMb: 513 }]])('el host no puede relajar el tope: %s', async (_name, isolation) => {
    expect((await validate(await open({ isolation }))).body)
      .toMatchObject({ status: 'blocked', category: 'technical_error', code: 'invalid_configuration', capability: 'document_validation' });
    expect(probe.launched).toEqual([]);
  });
});

describe('qap_document_validate: rechazos', () => {
  it('la ruta no sale del workspace', async () => {
    const outside = join(base, 'fuera');
    mkdirSync(outside);
    writeFileSync(join(outside, 'a.csv'), 'id\n1\n');
    symlinkSync(outside, join(workspace, 'enlace'), 'junction');
    const session = await open();
    const outsider = { status: 'blocked', category: 'missing_information', code: 'path_outside_workspace', retryable: false };
    for (const path of ['../fuera/a.csv', join(outside, 'a.csv'), 'enlace/a.csv']) expect((await validate(session, { ...CSV, path })).body, path).toMatchObject(outsider);
    if (process.platform === 'win32') {
      expect((await validate(session, { ...CSV, path: '\\\\servidor\\recurso\\a.csv' })).body).toMatchObject(outsider);
      expect((await validate(session, { ...CSV, path: 'a.csv:oculto' })).body).toMatchObject({ status: 'error', code: 'path_invalid' });
    }
    expect((await validate(session, { ...CSV, path: 'no-existe.csv' })).body).toMatchObject({ status: 'error', code: 'path_not_found', category: 'missing_information' });
    mkdirSync(join(workspace, 'carpeta'));
    expect((await validate(session, { ...CSV, path: 'carpeta' })).body).toMatchObject({ status: 'error', code: 'file_unreadable' });
    expect(probe.launched).toEqual([]);

    mkdirSync(join(workspace, '.qa'));
    symlinkSync(outside, join(workspace, '.qa', 'enlace'), 'junction');
    expect((await validate(session, { ...CSV, path: '.qa/enlace/a.csv' })).body).toEqual(INVALID);
  });

  it('un archivo mayor que el tope no se evalúa', async () => {
    expect((await validate(await open({ limits: { maxFileBytes: 5 } }))).body)
      .toMatchObject({ status: 'error', code: 'file_too_large', category: 'missing_information', details: { maxBytes: 5 } });
    expect(probe.launched).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['tipo desconocido', { kind: 'docx' }], ['csv en otro tipo', { kind: 'pdf', csv: {} }], ['limits', { limits: { maxCells: 1 } }],
    ['isolation', { isolation: { timeoutMs: 1 } }], ['xlsx', { xlsx: { trustStaleFormulaCache: true } }], ['otra acción', { action: 'close' }],
    ['sin aserciones', { assertions: [] }], ['aserciones ausentes', { assertions: undefined }], ['demasiadas aserciones', { assertions: Array.from({ length: 1_001 }, () => cell('1')) }],
    ['aserciones enormes', { assertions: [cell('x'.repeat(262_144))] }], ['tipo de aserción', { assertions: [{ type: 'sheet.formula' }] }],
    ['tipo heredado', { assertions: [{ type: 'constructor' }] }], ['aserción nula', { assertions: [null] }], ['id largo', { assertions: [cell('1', { id: 'x'.repeat(201) })] }],
    ['id con control', { assertions: [cell('1', { id: 'a\nb' })] }], ['csv con clave extra', { csv: { quote: "'" } }],
    ['csv con __proto__', { csv: JSON.parse('{"delimiter":",","__proto__":{"encoding":"x"}}') as unknown }], ['delimitador de dos caracteres', { csv: { delimiter: '||' } }],
    ['codificación', { csv: { encoding: 'utf-7' } }], ['ruta larga', { path: 'x'.repeat(1_025) }], ['ruta con control', { path: 'a\u0007.csv' }],
    ['ruta con NUL', { path: 'a.csv\0' }], ['ruta vacía', { path: ' ' }], ['ruta no textual', { path: ['a.csv'] }],
  ])('argumentos no admitidos: %s', async (_name, over) => {
    expect(await validate(await open(), { ...CSV, ...over })).toMatchObject({ isError: true, body: INVALID });
    expect(probe.launched).toEqual([]);
  });

  it('una expresión regular catastrófica queda acotada', async () => {
    writeFileSync(join(workspace, 'r.pdf'), pdf(`${'a'.repeat(40)}!`));
    const session = await open();
    const { body } = await validate(session, { path: 'r.pdf', kind: 'pdf', assertions: [{ type: 'pdf.textMatches', pattern: '^(a+)+$' }] });
    expect(body.verdict).not.toBe('PASS');
    expect((await validate(session)).body.verdict).toBe('PASS');
  }, SLOW);
});

describe('qap_document_validate: turnos', () => {
  it('la cola del workspace rechaza lo que no cabe', async () => {
    const session = await open({ isolation: { maxConcurrent: 1, maxQueued: 0 } }, fakeChild(HANG));
    const running = validate(session).then(() => undefined, () => undefined);
    await until(() => probe.launched.length === 1, 'el primer proceso');
    expect((await validate(session)).body).toMatchObject({ status: 'blocked', code: 'document_evaluation_queue_full', category: 'technical_error', retryable: true });
    await session.server.close();
    await running;
    expect(probe.launched).toHaveLength(1);
  }, SLOW);

  it('el turno global admite dos en curso y ocho en espera', async () => {
    const runtime = new CapabilityRuntime();
    onClose(() => runtime.close());
    const signal = new AbortController().signal;
    const granted = await Promise.all([runtime.enterDocuments(signal), runtime.enterDocuments(signal)]);
    const controllers = Array.from({ length: 8 }, () => new AbortController());
    const order: number[] = [];
    const waiting = controllers.map((controller, index) => runtime.enterDocuments(controller.signal).then((turn) => {
      order.push(index);
      return turn;
    }));
    expect(await runtime.enterDocuments(signal)).toBe('queue_full');
    expect(order).toEqual([]);

    controllers[0].abort();
    expect(await waiting[0]).toBe('cancelled');
    const [first] = granted;
    if (typeof first !== 'function') throw new Error('sin turno');
    first();
    first(); // Liberar dos veces no regala un turno.
    expect(await waiting[1]).toBeTypeOf('function');
    expect(order).toEqual([0, 1]);
    expect(await runtime.enterDocuments(AbortSignal.abort())).toBe('cancelled');
    await runtime.close();
    expect(await Promise.all(waiting.slice(2))).toEqual(Array.from({ length: 6 }, () => 'cancelled'));
  });

  it('varios workspaces no suman más de dos procesos', async () => {
    const other = join(base, 'otro');
    mkdirSync(other);
    writeFileSync(join(other, 'a.csv'), 'id\n1\n');
    const session = await connect([workspace, other], options({}, fakeChild(HANG)));
    const calls = [validate(session, CSV, workspace), validate(session, CSV, other)];
    await until(() => probe.launched.length === 2, 'dos procesos');
    calls.push(...Array.from({ length: 8 }, (_, index) => validate(session, CSV, index % 2 === 0 ? workspace : other)));
    const settled = Promise.allSettled(calls);
    // Que esta no quepa prueba que las ocho anteriores ya están esperando.
    expect((await validate(session, CSV, other)).body.code).toBe('document_evaluation_queue_full');
    expect(probe.launched).toHaveLength(2);
    await session.server.close();
    await settled;
    expect(probe.launched).toHaveLength(2);
  }, SLOW);

  it('cerrar el servidor mata al hijo en curso', async () => {
    const session = await open({}, fakeChild(HANG));
    const running = validate(session).then(() => undefined, () => undefined);
    await until(() => probe.launched.length === 1, 'el proceso');
    await session.server.close();
    expect(isAlive(probe.launched[0].child.pid)).toBe(false);
    await running;
  }, SLOW);

  it('retirar el workspace mata al hijo y el siguiente uso vuelve a funcionar', async () => {
    const runtime = new CapabilityRuntime(options({}, fakeChild(HANG)));
    onClose(() => runtime.close());
    const input = { path: 'a.csv', kind: 'csv', assertions: [] } as const;
    const running = runtime.ports(workspace).documentValidation.validate(input);
    await until(() => probe.launched.length === 1, 'el proceso');
    const signal = runtime.signalFor(workspace, new AbortController().signal);
    runtime.forget(workspace);
    expect(signal.aborted).toBe(true);
    expect(await running).toMatchObject({ ok: false, failure: { code: 'document_evaluation_closed' } });
    expect(isAlive(probe.launched[0].child.pid)).toBe(false);
    expect(runtime.availability(workspace, 'document_validation')).toBe('available');
    expect(runtime.signalFor(workspace, new AbortController().signal).aborted).toBe(false);
  }, SLOW);
});

describe('qap_document_validate: tamaño de la respuesta', () => {
  it('recorta las aserciones y conserva los recuentos', async () => {
    const assertions = Array.from({ length: 1_000 }, (_, index) => cell('x'.repeat(150), { id: `a${index}` }));
    const { body, text } = await validate(await open(), { ...CSV, assertions });
    expect(body).toMatchObject({ status: 'success', verdict: 'FAIL', counts: { FAIL: 1_000 }, truncated: true, total: 1_000 });
    expect(body.assertions.length).toBeGreaterThan(0);
    expect(body.assertions.length).toBeLessThan(1_000);
    expect(text.length).toBeLessThanOrEqual(262_144);
  }, SLOW);

  it('sustituye un valor largo por su tamaño', async () => {
    const { body } = await validate(await open(), { ...CSV, assertions: [cell('x'.repeat(3_000))] });
    expect(body).toMatchObject({ verdict: 'FAIL', assertions: [{ expected: { omitted: true, chars: expect.any(Number) } }] });
    expect(body).not.toHaveProperty('truncated');
  }, SLOW);
});
