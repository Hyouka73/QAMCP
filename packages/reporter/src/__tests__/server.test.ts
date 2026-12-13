import { linkSync, mkdirSync, mkdtempSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request } from 'node:http';

import { chromium } from 'playwright-core';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import type { IStorage } from '@qap/engine';

import { QapDatabase } from '../persistence/sqlite-client.js';
import { startViewerServer, type ViewerServerInstance } from '../server/server.js';

const accessToken = 'OP01-synthetic-viewer-credential-only';
const authorization = 'Basic ' + Buffer.from('qap:' + accessToken).toString('base64');
const authorizedFetch = (url: string, options: RequestInit = {}) =>
  fetch(url, { ...options, headers: { ...options.headers, authorization } });

describe('ViewerServer (S5-006)', () => {
  let serverInstance: ViewerServerInstance | null = null;
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'qap-op01-viewer-')); });
  let dummyServer: ReturnType<typeof createServer> | null = null;

  afterEach(async () => {
    if (serverInstance) {
      await serverInstance.close();
      serverInstance = null;
    }
    if (dummyServer) {
      await new Promise<void>((resolve) => dummyServer!.close(() => resolve()));
      dummyServer = null;
    }
    rmSync(root, { recursive: true, force: true });
  });

  const createMockStorage = (): IStorage => {
    return {
      getProjectRoot: () => root,
      getProjectContext: async () => ({
        _version: '1',
        project_name: 'Test Project',
      }),
      listModules: async () => ['auth', 'simulation'],
      getModuleContext: async (m: string) => ({
        _version: '1',
        objective: `Module ${m}`,
        routes: [`/${m}`],
        manually_edited: false,
      }),
      getRepoMap: async () => null,
      listTestCases: async () => [],
      getModulePrereqs: async () => null,
      listFlows: async () => [],
      exists: async () => false,
      list: async () => [],
    } as unknown as IStorage;
  };

  it('debe responder HTTP 200 en / con la plantilla HTML', async () => {
    const storage = createMockStorage();
    serverInstance = await startViewerServer({
      storage,
      accessToken,
      port: 9380,
      host: '127.0.0.1',
      silent: true,
    });

    expect(serverInstance.url).toBe('http://127.0.0.1:9380');

    const res = await authorizedFetch(`${serverInstance.url}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');

    const body = await res.text();
    expect(body).toContain('QAP v3.0');
    expect(body).toContain('Architectural DAG');
  });

  it('debe responder HTTP 200 en /api/graph con el JSON del payload', async () => {
    const storage = createMockStorage();
    serverInstance = await startViewerServer({
      storage,
      accessToken,
      port: 9382,
      host: '127.0.0.1',
      silent: true,
    });

    const res = await authorizedFetch(`${serverInstance.url}/api/graph`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');

    const json = (await res.json()) as {
      projectName: string;
      nodes: Array<{ id: string }>;
      edges: unknown[];
    };
    expect(json.projectName).toBe('Test Project');
    expect(json.nodes).toHaveLength(2);
    expect(json.nodes.map((n) => n.id)).toEqual(['auth', 'simulation']);
  });

  it('debe reintentar en el puerto siguiente si el puerto preferido esta ocupado (EADDRINUSE)', async () => {
    // 1. Ocupar el puerto 9384 con un servidor dummy
    dummyServer = createServer((_req, res) => {
      res.end('occupied');
    });
    await new Promise<void>((resolve) => {
      dummyServer!.listen(9384, '127.0.0.1', () => resolve());
    });

    // 2. Intentar levantar startViewerServer en el puerto 9384
    const storage = createMockStorage();
    serverInstance = await startViewerServer({
      storage,
      accessToken,
      port: 9384,
      host: '127.0.0.1',
      silent: true,
    });

    // Debe haber hecho fallback al puerto 9385
    expect(serverInstance.port).toBe(9385);
    expect(serverInstance.url).toBe('http://127.0.0.1:9385');

    const res = await authorizedFetch(`${serverInstance.url}/api/graph`);
    expect(res.status).toBe(200);
  });
  it('OP-01 lista solo reportes confinados y bloquea metodos, enlaces y rutas invalidas', async () => {
    const exec = join(root, '.qa', 'executions');
    const outside = join(root, 'outside');
    mkdirSync(exec, { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(exec, 'fixture.report.json'), '{"value":"synthetic"}');
    writeFileSync(join(outside, 'private.report.json'), 'synthetic-private');
    linkSync(join(outside, 'private.report.json'), join(exec, 'hardlink.report.json'));
    serverInstance = await startViewerServer({ storage: createMockStorage(), accessToken, port: 0, silent: true });
    const url = serverInstance.url;
    await expect(startViewerServer({ storage: createMockStorage(), accessToken: '' })).rejects.toThrow('deshabilitado');
    const unauthorized = await fetch(url + '/api/reports');
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get('www-authenticate')).toContain('Basic');
    const catalog = await authorizedFetch(url + '/api/reports');
    expect(catalog.headers.get('cache-control')).toBe('no-store');
    expect((await catalog.json() as { reports: unknown[] }).reports).toMatchObject([{ executionId: 'fixture', formats: ['json'] }]);
    expect(await (await authorizedFetch(url + '/api/reports/fixture/json')).json()).toEqual({ value: 'synthetic' });
    expect((await authorizedFetch(url + '/artifacts/outside/private.report.json')).status).toBe(404);
    expect((await authorizedFetch(url + '/api/reports/hardlink/json')).status).toBe(403);
    for (const method of ['DELETE', 'PATCH', 'POST', 'OPTIONS']) {
      const denied = await authorizedFetch(url + '/api/runs/fixture', { method });
      expect(denied.status).toBe(405);
      expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect((await authorizedFetch(url, { headers: { Origin: 'https://fixture.invalid' } })).status).toBe(403);
    for (const [path, headers, status] of [
      ['/api/reports/../fixture/json', {}, 400],
      ['/api/reports/%252e%252e/json', {}, 400],
      ['/artifacts/C:%5cfixture.png', {}, 400],
      ['http://fixture.invalid/api/reports', {}, 400],
      ['/api/reports', { Host: 'fixture.invalid' }, 403],
    ] as const) {
      const code = await new Promise<number | undefined>((resolve, reject) => {
        const req = request(url, { path, headers: { ...headers, authorization } }, res => { res.resume(); resolve(res.statusCode); });
        req.on('error', reject);
        req.end();
      });
      expect(code).toBe(status);
    }
    rmSync(join(exec, 'fixture.report.json'));
    rmSync(join(exec, 'hardlink.report.json'));
    rmdirSync(exec);
    symlinkSync(outside, exec, 'junction');
    expect((await authorizedFetch(url + '/api/reports/private/json')).status).toBe(403);
    expect((await authorizedFetch(url + '/api/reports')).status).toBe(403);
    await expect(startViewerServer({ storage: createMockStorage(), host: '0.0.0.0' })).rejects.toThrow('loopback');
  });

  it('OP-01 funciona sin red externa y mantiene inerte el contenido de reportes', async () => {
    const exec = join(root, '.qa', 'executions');
    mkdirSync(exec, { recursive: true });
    writeFileSync(join(exec, 'fixture.report.html'), [
      '<!doctype html><title>Reporte de prueba</title>',
      '<meta http-equiv="refresh" content="0;url=https://fixture.invalid/refresh">',
      '<script>document.title = "marker-script"</script>',
      '<img src="https://fixture.invalid/marker" onerror="document.title = &quot;marker-event&quot;">',
    ].join(''));
    serverInstance = await startViewerServer({ storage: createMockStorage(), accessToken, port: 0, silent: true });
    const url = serverInstance.url;
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ httpCredentials: { username: 'qap', password: accessToken } });
      const attemptedExternalRequests: string[] = [];
      await page.route('**/*', route => {
        if (new URL(route.request().url()).origin === url) return route.continue();
        attemptedExternalRequests.push(route.request().url());
        return route.abort();
      });
      await page.goto(url);
      await page.locator('#tab-telemetry').click();
      await expect.poll(() => page.locator('#view-telemetry').isVisible()).toBe(true);
      const report = await page.goto(url + '/api/reports/fixture/html');
      expect(report?.ok()).toBe(true);
      expect(await page.title()).toBe('Reporte de prueba');
      expect(attemptedExternalRequests).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 15000);
  it('OP-01 reproduce por rangos solo multimedia publicada en el catalogo', async () => {
    const runtime = join(root, '.qa', 'runtime');
    const artifacts = join(runtime, 'runs', 'fixture-run', 'artifacts');
    mkdirSync(artifacts, { recursive: true });
    writeFileSync(join(artifacts, 'attempt.webm'), Buffer.from([10, 11, 12, 13, 14]));
    writeFileSync(join(artifacts, 'unregistered.webm'), Buffer.from([20]));
    const db = new QapDatabase(runtime);
    try {
      db.saveRun({
        runId: 'fixture-run', startedAt: '2026-12-11T00:00:00Z', finishedAt: '2026-12-11T00:00:01Z',
        overallStatus: 'passed', totalDurationMs: 1000, steps: [],
        environment: { gitCommit: '', gitBranch: '', hostOs: '', runnerFramework: '' },
        artifacts: { video: { filename: 'attempt.webm', durationSec: 1, sizeBytes: 5, mimeType: 'video/webm' },
          totalDiskUsageBytes: 5, screenshots: [] },
        lifecycle: { pinned: false, createdAt: '2026-12-11T00:00:00Z' },
      });
    } finally { db.close(); }
    serverInstance = await startViewerServer({ storage: createMockStorage(), accessToken, port: 0, silent: true });
    const media = serverInstance.url + '/artifacts/fixture-run/artifacts/';
    const partial = await authorizedFetch(media + 'attempt.webm', { headers: { Range: 'bytes=1-3' } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe('bytes 1-3/5');
    expect([...new Uint8Array(await partial.arrayBuffer())]).toEqual([11, 12, 13]);
    const invalid = await authorizedFetch(media + 'attempt.webm', { headers: { Range: 'bytes=10-' } });
    expect(invalid.status).toBe(416);
    expect((await authorizedFetch(media + 'unregistered.webm')).status).toBe(404);
  });
});
