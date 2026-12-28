import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SchemaValidator, type TCCase } from '@qap/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PlaywrightRunner } from '../runner.js';

const PRIOR = '550e8400-e29b-41d4-a716-446655440001@1', ID = '550e8400-e29b-41d4-a716-446655440002', OTHER = '550e8400-e29b-41d4-a716-446655440003';

describe('pasos previos de un flujo', () => {
  let server: Server, base: string, root: string;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'qap-previos-'));
    server = createServer((_request, response) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<h1>Créditos</h1><p id="saldo">Saldo 100</p>'));
    await new Promise<void>(done => { server.listen(0, '127.0.0.1', done); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise(done => { server.close(done); });
    rmSync(root, { recursive: true, force: true });
  });

  const flow = (heading: string, balance: string, id = ID): TCCase => ({ _version: '1', id, name: 'Ver el saldo', steps: [
    { type: 'navigate', url: base, prior_case: PRIOR },
    { type: 'waitFor', selector: `h1:has-text("${heading}")`, timeout: 1500, prior_case: PRIOR },
    { type: 'assert', selector: '#saldo', assertion_type: 'contains', expected: balance, timeout: 1500 },
  ] });
  const run = (...cases: TCCase[]) => new PlaywrightRunner({ projectRoot: root }).execute({ modules: ['creditos'], cases: cases.map(item => item.id) },
    { headless: true, registerSignalHandlers: false, storageResolver: async (_module, id) => cases.find(item => item.id === id)! });

  it('los recorre, los separa de lo que se prueba y el resultado cumple el esquema', async () => {
    const result = await run(flow('Créditos', 'Saldo 100'));
    expect(result.summary).toMatchObject({ passed: 1, failed: 0, not_run: 0 });
    expect(result.cases[0].steps!.map(step => step.prior_case ?? null)).toEqual([PRIOR, PRIOR, null]);
    expect(new SchemaValidator().validateExecutionResult(result).valid).toBe(true);
  }, 60_000);

  it('si uno no se completa, la prueba queda bloqueada, y el resto sigue', async () => {
    const result = await run(flow('Otro nombre', 'Saldo 100'), flow('Créditos', 'Saldo 100', OTHER));
    expect(result.summary).toMatchObject({ passed: 1, failed: 0, not_run: 1 });
    expect(result.timed_out).toBe(false);
    expect(result.cases[0]).toMatchObject({ result: 'not_run', not_run_reason: expect.stringContaining('paso previo 2') });
    expect(result.cases[0]).not.toHaveProperty('failure_type');
    expect(result.cases[0].steps!.at(-1)).toMatchObject({ status: 'failed', prior_case: PRIOR });
    expect(new SchemaValidator().validateExecutionResult(result).valid).toBe(true);
  }, 60_000);

  it('si falla lo que se prueba, sigue siendo una prueba fallida', async () => {
    const result = await run(flow('Créditos', 'Saldo 999'));
    expect(result.summary).toMatchObject({ passed: 0, failed: 1, not_run: 0 });
  }, 60_000);
});
