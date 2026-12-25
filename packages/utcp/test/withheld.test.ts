import type http from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { createUtcpEngine, type ExecutionRequest, type UtcpClock, type UtcpExecutionResult, type UtcpPolicy } from '../src/index.js';

import { registerHttp } from './helpers/contracts.js';
import { startServer, type TestServer } from './helpers/server.js';

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
async function serve(handler: (res: http.ServerResponse) => void): Promise<TestServer> {
  const server = await startServer((_req, res) => handler(res));
  servers.push(server);
  return server;
}

const inputs = { type: 'object', properties: { q: { type: 'string' }, api_key: { type: 'string' } } };
async function invoke(port: number, request: Partial<ExecutionRequest>, policy: UtcpPolicy['http'] = {}, clock?: UtcpClock): Promise<UtcpExecutionResult> {
  const engine = createUtcpEngine({ policy: { http: { allowPrivate: ['127.0.0.0/8'], ...policy } }, ...(clock ? { clock } : {}) });
  const ref = registerHttp(engine, `http://127.0.0.1:${port}/`, {}, { inputs, outputs: { type: 'object', required: ['ausente'] } });
  return engine.execute({ ...ref, ...request });
}

describe('withholdResponse', () => {
  it('HTTP: sustituye la evidencia y la salida, y no comprueba outputs', async () => {
    const server = await serve((res) => res.writeHead(200, { location: '/cb?token=4821', 'set-cookie': 'sid=luna' }).end('{"a":1}'));
    const result = await invoke(server.port, {
      args: { q: 'perro-4821-clave', api_key: 'clave' }, headers: { Authorization: 'Bearer credencial' }, withholdResponse: 'always', evidenceExcerpts: true,
    });
    expect(result).toMatchObject({ status: 'ok', code: 'ok', output: null, evidence: null, sensitiveInputs: true });
    // Lo que se sabía antes de enviar se sigue ocultando; lo que trae la respuesta no cambia nada.
    const url = `http://127.0.0.1:${server.port}/?api_key=%5BREDACTED%5D&q=perro-4821-%5BREDACTED%5D`;
    expect(result.withheldEvidence).toEqual({
      kind: 'http', contract: result.contract, dispatched: true, connectedAddress: '127.0.0.1', response: { status: 200, complete: true },
      request: { method: 'GET', url, headers: { authorization: '[REDACTED]', 'accept-encoding': 'identity' }, bodySha256: null, bodyBytes: 0 },
      guardDecisions: [expect.objectContaining({ phase: 'address', allowed: true, url })],
      timing: { startedAt: expect.any(String), durationMs: expect.any(Number), timeoutMs: 30_000 },
    });
  });

  it('no sigue redirecciones aunque la política lo permita, lleguen o no con Location', async () => {
    const target = await serve((res) => res.end('{}'));
    for (const headers of [{ location: `http://127.0.0.1:${target.port}/` }, { location: 'http://[' }, {}]) {
      const server = await serve((res) => res.writeHead(302, headers).end('texto'));
      expect(await invoke(server.port, { withholdResponse: 'always' }, { followRedirects: true })).toMatchObject({
        status: 'blocked', code: 'blocked_redirect_not_followed', withheldEvidence: { response: { status: 302, complete: true }, guardDecisions: [{ phase: 'address' }] },
      });
    }
    expect(target.requests).toEqual([]);
  });

  it.each([
    ['never', { api_key: 'clave' }, false], [undefined, { api_key: 'clave' }, false], ['when_sensitive', { q: 'x' }, false], ['when_sensitive', { api_key: 'clave' }, true],
  ] as const)('%s con %j → %s', async (withholdResponse, args, withheld) => {
    const server = await serve((res) => res.end('{"ausente":1}'));
    const result = await invoke(server.port, { args, ...(withholdResponse ? { withholdResponse } : {}) });
    expect(result).toMatchObject({ code: 'ok', output: withheld ? null : { text: '{"ausente":1}' } });
    expect(result.evidence === null).toBe(withheld);
    expect('withheldEvidence' in result).toBe(withheld);
  });

  it('un valor desconocido no llega a enviar nada', async () => {
    const server = await serve((res) => res.end());
    expect(await invoke(server.port, { withholdResponse: 'siempre' } as unknown as Partial<ExecutionRequest>)).toMatchObject({ code: 'execution_options_invalid' });
    expect(server.requests).toEqual([]);
  });

  it('redondea la duración a décimas de segundo hacia arriba', async () => {
    const server = await serve((res) => res.end('x'));
    const durations = [];
    for (const step of [0, 0.4, 100, 100.1]) {
      let tick = 0;
      const clock: UtcpClock = { now: () => 0, monotonic: () => step * tick++, schedule: () => () => undefined };
      durations.push((await invoke(server.port, { withholdResponse: 'always' }, {}, clock)).withheldEvidence?.timing.durationMs);
    }
    expect(durations).toEqual([0, 100, 100, 200]);
  });

  it('CLI: solo queda el desenlace', async () => {
    const run = async (source: string, cli: Partial<NonNullable<UtcpPolicy['cli']>> = {}) => {
      const engine = createUtcpEngine({ policy: { cli: { commands: { node: { executable: process.execPath } }, ...cli } } });
      const [contract] = engine.discover({ type: 'cli', definition: { name: 'c', command: 'node', args: ['-e', source], outputs: { type: 'boolean' } } }).contracts;
      const { contractId, sha256 } = engine.register(contract);
      return engine.execute({ contractId, expectedSha256: sha256, withholdResponse: 'always' });
    };
    const ok = await run('process.stdout.write("4821")', { env: { QAP_X: 'valor' } });
    expect(ok).toMatchObject({ status: 'ok', output: null, evidence: null });
    expect(ok.withheldEvidence).toEqual({
      kind: 'cli', contract: ok.contract, dispatched: true, command: 'node', argv: ['-e', 'process.stdout.write("4821")'], envNames: ['QAP_X'],
      timedOut: false, killConfirmed: null, timing: { startedAt: expect.any(String), durationMs: expect.any(Number), timeoutMs: 30_000 },
    });
    const failed = await run('process.stderr.write("luna"); process.exitCode = 48');
    expect(failed).toMatchObject({ status: 'error', code: 'cli_nonzero_exit', output: null, cause: null, evidence: null });
    expect(failed.message).not.toContain('48');
    const missing = await run('0', { commands: { node: { executable: `${process.execPath}-no-existe` } } });
    expect(missing).toMatchObject({ code: 'cli_spawn_failed', cause: null, withheldEvidence: { dispatched: false } });
  });
});
