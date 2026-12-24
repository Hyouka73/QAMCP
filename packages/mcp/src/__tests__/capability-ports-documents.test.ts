import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createCapabilityPorts,
  type DocumentValidation,
  type DocumentValidationHostConfig,
  type DocumentValidationInput,
  type PortResult,
} from '../ports/index.js';

const OUTSIDE = { ok: false, failure: { code: 'path_outside_workspace', message: 'La ruta queda fuera de la raíz del workspace.' } };
const CSV = 'id,total\n1,10\n2,20\n';

let base: string;
let workspace: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'qap-ports-docs-'));
  workspace = join(base, 'workspace');
  mkdirSync(join(workspace, 'salidas'), { recursive: true });
  mkdirSync(join(base, 'workspace-ajeno'));
  writeFileSync(join(workspace, 'salidas', 'pedidos.csv'), CSV);
  writeFileSync(join(workspace, 'salidas', 'vacio.csv'), 'id,total\n');
  writeFileSync(join(base, 'workspace-ajeno', 'secreto.csv'), CSV);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const validate = (input: DocumentValidationInput, config: DocumentValidationHostConfig = {}) =>
  createCapabilityPorts({ workspaceRoot: workspace, documentValidation: config }).documentValidation.validate(input);

function unwrap(result: PortResult<DocumentValidation, string>): DocumentValidation {
  if (!result.ok) throw new Error(`${result.failure.code}: ${result.failure.message}`);
  return result.value;
}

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

const cell = (id: string, equals: string) => ({ id, type: 'sheet.cell' as const, cell: 'A2', equals });
const noRows = { id: 'sin-filas', type: 'sheet.schema' as const, columns: [{ header: 'id', type: 'integer' as const }] };

describe('DocumentValidationPort', () => {
  it('valida CSV y PDF del workspace con evidencia sin rutas del host', async () => {
    const result = unwrap(await validate({ path: 'salidas/pedidos.csv', kind: 'csv', assertions: [cell('a2', '1')] }));
    expect(result).toMatchObject({
      workspacePath: 'salidas/pedidos.csv', verdict: 'PASS', unresolved: [],
      qap: { step: { status: 'PASS' }, epistemic: { verdict: 'pass' } },
    });
    expect(result.evidence.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(result.evidence.json)).toMatchObject({ document: { name: 'salidas/pedidos.csv' }, verdict: 'PASS' });

    writeFileSync(join(workspace, 'r.pdf'), pdf('Total 42'));
    const document = join(workspace, 'r.pdf');
    expect(unwrap(await validate({ path: document, kind: 'pdf', assertions: [{ type: 'pdf.textContains', text: 'Total 42' }] })))
      .toMatchObject({ workspacePath: 'r.pdf', verdict: 'PASS' });
  });

  it('INDETERMINATE no se degrada a PASS', async () => {
    const result = unwrap(await validate({ path: 'salidas/vacio.csv', kind: 'csv', assertions: [noRows] }));
    expect(result).toMatchObject({
      verdict: 'INDETERMINATE', code: 'SCHEMA_NO_DATA_ROWS',
      qap: { step: { status: 'not_run' }, epistemic: { verdict: 'indeterminate' } },
      unresolved: [{ id: 'sin-filas', verdict: 'INDETERMINATE', code: 'SCHEMA_NO_DATA_ROWS' }],
    });
    expect(result.qap.step.message).toMatch(/^SCHEMA_NO_DATA_ROWS: /);
    expect(unwrap(await validate({ path: 'salidas/pedidos.csv', kind: 'csv', assertions: [] })))
      .toMatchObject({ verdict: 'INDETERMINATE', code: 'NO_ASSERTIONS', qap: { step: { status: 'not_run' } } });
  });

  it('ERROR no se degrada: documento ilegible', async () => {
    writeFileSync(join(workspace, 'roto.pdf'), 'no es un pdf');
    expect(unwrap(await validate({ path: 'roto.pdf', kind: 'pdf', assertions: [{ id: 'p', type: 'pdf.pageCount', equals: 1 }] })))
      .toMatchObject({
        verdict: 'ERROR', code: 'PDF_HEADER_MISSING',
        qap: { step: { status: 'technical_error' }, epistemic: { verdict: 'indeterminate' } },
        unresolved: [{ id: 'p', verdict: 'ERROR', code: 'PDF_HEADER_MISSING' }],
      });
  });

  it('un FAIL agregado no oculta lo no decidido', async () => {
    const assertions = [
      { ...cell('ok', 'id'), cell: 'A1' }, { ...cell('mal', 'otro'), cell: 'A1' }, noRows, { ...cell('invalida', 'x'), cell: 'no-es-celda' },
    ];
    const result = unwrap(await validate({ path: 'salidas/vacio.csv', kind: 'csv', assertions }));
    expect(result.verdict).toBe('FAIL');
    expect(result.counts).toEqual({ PASS: 1, FAIL: 1, INDETERMINATE: 1, ERROR: 1 });
    expect(result.unresolved.map(({ id, verdict }) => [id, verdict])).toEqual([['sin-filas', 'INDETERMINATE'], ['invalida', 'ERROR']]);
    expect(result.assertions.map(({ id, qap }) => [id, qap.step.status])).toEqual([
      ['ok', 'PASS'], ['mal', 'FAIL'], ['sin-filas', 'not_run'], ['invalida', 'technical_error'],
    ]);
  });

  it('rechaza traversal, rutas absolutas ajenas, prefijos parecidos y la propia raíz', async () => {
    for (const path of ['../workspace-ajeno/secreto.csv', join(base, 'workspace-ajeno', 'secreto.csv'), 'salidas/../../workspace-ajeno/secreto.csv', '.']) {
      expect(await validate({ path, kind: 'csv', assertions: [cell('x', '1')] }), path).toEqual(OUTSIDE);
    }
  });

  it('rechaza un enlace de directorio que escapa y admite uno interno', async () => {
    symlinkSync(join(base, 'workspace-ajeno'), join(workspace, 'enlace'), 'junction');
    symlinkSync(join(workspace, 'salidas'), join(workspace, 'interno'), 'junction');
    expect(await validate({ path: 'enlace/secreto.csv', kind: 'csv', assertions: [cell('x', '1')] })).toEqual(OUTSIDE);
    expect(unwrap(await validate({ path: 'interno/pedidos.csv', kind: 'csv', assertions: [cell('x', '1')] })))
      .toMatchObject({ workspacePath: 'salidas/pedidos.csv', verdict: 'PASS' });
  });

  it('distingue ruta inválida, inexistente y workspace no disponible', async () => {
    const input = { kind: 'csv' as const, assertions: [] };
    expect(await validate({ ...input, path: 'a\0b' }))
      .toEqual({ ok: false, failure: { code: 'path_invalid', message: 'La ruta debe ser una cadena no vacía y sin NUL.' } });
    expect(await validate({ ...input, path: 'no-existe.csv' })).toEqual({
      ok: false, failure: { code: 'path_not_found', message: 'No se pudo resolver la ruta dentro del workspace.', details: { cause: 'ENOENT' } },
    });
    const { documentValidation } = createCapabilityPorts({ workspaceRoot: join(base, 'no-existe'), documentValidation: {} });
    expect(await documentValidation.validate({ ...input, path: 'x.csv' })).toEqual({
      ok: false, failure: { code: 'workspace_unavailable', message: 'La raíz del workspace no se puede resolver.', details: { cause: 'ENOENT' } },
    });
  });

  it('la solicitud no puede ampliar los límites del host', async () => {
    const smuggled = { path: 'salidas/pedidos.csv', kind: 'csv' as const, assertions: [cell('x', '1')], limits: { maxFileBytes: 1_000_000, maxCells: 1_000 } };
    // El tamaño lo comprueba el puerto antes de lanzar la evaluación; el resto de límites, el validador.
    expect(await validate(smuggled, { limits: { maxFileBytes: 4 } })).toEqual({
      ok: false,
      failure: { code: 'file_too_large', message: 'El archivo mide 19 bytes; el límite es 4.', details: { sizeBytes: 19, maxBytes: 4 } },
    });
    expect(unwrap(await validate(smuggled, { limits: { maxCells: 1 } }))).toMatchObject({ verdict: 'ERROR', code: 'LIMIT_CELLS' });
  });

  it('sin configurar o sin raíz devuelve capability_unavailable', async () => {
    const input = { path: 'x.csv', kind: 'csv' as const, assertions: [] };
    const failure = { code: 'capability_unavailable', capability: 'document_validation' };
    expect(await createCapabilityPorts({ workspaceRoot: workspace }).documentValidation.validate(input)).toEqual({
      ok: false, failure: { ...failure, reason: 'not_configured', message: 'El host no ha configurado la validación de documentos.' },
    });
    expect(await createCapabilityPorts({ documentValidation: {} }).documentValidation.validate(input)).toEqual({
      ok: false,
      failure: { ...failure, reason: 'invalid_configuration', message: 'La validación de documentos exige una raíz de workspace absoluta.' },
    });
  });
});
