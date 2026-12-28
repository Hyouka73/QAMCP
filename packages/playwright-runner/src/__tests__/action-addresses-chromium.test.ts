import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { TCCase } from '@qap/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PlaywrightRunner } from '../runner.js';

describe('the plan runner keeps action addresses closed', () => {
  let server: Server;
  let origin: string;
  let root: string;
  let hits: string[];
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'qap-action-address-'));
    hits = [];
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (req.url === '/reportes') { res.writeHead(302, { location: '/salir' }).end(); return; }
      if (req.url === '/panel') { res.writeHead(302, { location: '/a' }).end(); return; }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><h1 id="title">Lista</h1>');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    rmSync(root, { recursive: true, force: true });
  });

  const execute = (path: string, readOnly: boolean) => {
    const testCase: TCCase = { _version: '1', id: '550e8400-e29b-41d4-a716-446655440000', name: 'Dirección', steps: [
      { type: 'navigate', url: origin + path }, { type: 'assert', selector: '#title', assertion_type: 'visible', timeout: 1000 }] };
    return new PlaywrightRunner().execute({ modules: ['fixture'], cases: [testCase.id] }, {
      projectRoot: root, storageResolver: async () => testCase, registerSignalHandlers: false, recordVideo: false, recordTrace: false,
      actionPathnames: ['/a'], ...(readOnly ? { readOnlyOrigin: origin } : { allowedOrigins: [origin] }),
    });
  };

  it.each([['/borrar-todo', true], ['/borrar-todo', false], ['/%62orrar-todo', false], ['/A/', false], ['/a', true]] as const)(
    'does not request %s (read only: %s)', async (path, readOnly) => {
      expect((await execute(path, readOnly)).summary.passed).toBe(0);
      expect(hits).toEqual([]);
    }, 60000);

  it.each([['/reportes'], ['/panel']])('does not follow %s when it redirects to an action', async path => {
    expect((await execute(path, true)).summary.passed).toBe(0);
    expect(hits.filter(hit => hit !== path && hit !== '/favicon.ico')).toEqual([]);
  }, 60000);

  it('still opens an ordinary page', async () => {
    expect((await execute('/pedidos', true)).summary.passed).toBe(1);
  }, 60000);
});
