import { linkSync, mkdirSync, mkdtempSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';

import { chromium, type Page } from 'playwright-core';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import type { IStorage } from '@qap/engine';

import { QapDatabase } from '../persistence/sqlite-client.js';
import { startViewerServer, type ViewerServerInstance } from '../server/server.js';
import { getTemplateHtml } from '../template/index.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void;
    prepare(sql: string): { run(...params: unknown[]): unknown } };
};

const accessToken = 'OP01-synthetic-viewer-credential-only';
const authorization = 'Basic ' + Buffer.from('qap:' + accessToken).toString('base64');
const authorizedFetch = (url: string, options: RequestInit = {}) =>
  fetch(url, { ...options, headers: { ...options.headers, authorization } });

/** Abre el visor y espera a que /api/definitions responda bien y la vista inicial este pintada; si no, falla. */
const openViewer = async (page: Page, url: string) => {
  const [definitions] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/definitions', { timeout: 10_000 }),
    page.goto(url),
  ]);
  expect(definitions.status()).toBe(200);
  await page.locator('#swimlanes-container [data-action="capability"]').first().waitFor({ timeout: 10_000 });
};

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

  it('AR-50 la plantilla no carga recursos externos ni usa sinks HTML ni handlers inline', () => {
    const html = getTemplateHtml();
    expect(html).toContain('id="swimlanes-container"');
    // Recursos externos: ningun src/href absoluto o protocol-relative, ni @import / url() remotos.
    expect(html).not.toMatch(/\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/@import/i);
    expect(html).not.toMatch(/url\(\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/<script[^>]*\ssrc\s*=/i);
    // Handlers inline y sinks de HTML.
    expect(html).not.toMatch(/onclick\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=\s*["']/i);
    expect(html).not.toMatch(/\.innerHTML\b/);
    expect(html).not.toMatch(/\.outerHTML\b|insertAdjacentHTML|document\.write/);
    // La delegacion data-action y el video codificado se mantienen.
    expect(html).toMatch(/closest\('\[data-action\]'\)/);
    expect(html).toMatch(/encodeURIComponent\(run\.runId\)/);
  });

  it('AR-50 renderiza literalmente payloads XSS de definiciones y corridas sin ejecutarlos', async () => {
    const IMG = '<img src=x onerror="window.__xss=1">';
    const SVG = '"><svg onload=window.__xss=1>';
    const defs = join(root, '.qa', 'definitions');
    for (const dir of ['modules', 'flows', 'guardrails']) mkdirSync(join(defs, dir), { recursive: true });
    writeFileSync(join(defs, 'modules', 'xss.json'), JSON.stringify({
      id: 'mod-' + SVG, name: 'Modulo ' + IMG, category: SVG, ownerSquad: IMG,
      capabilities: [
        { id: 'cap-' + IMG, name: 'Cap ' + SVG, type: 'ui-interaction', description: 'Desc ' + IMG,
          moduleId: 'mod ' + SVG, emits: [],
          prerequisiteGroups: [{ mode: 'ALL', requirements: [{ capabilityId: 'cap-' + SVG }] }],
          testBinding: { file: 'file ' + IMG, identifier: 'ident ' + SVG } },
        { id: 'cap-' + SVG, name: 'Raiz ' + IMG, type: 'api-rest', moduleId: 'mod', emits: [], prerequisiteGroups: [] },
      ],
    }));
    writeFileSync(join(defs, 'flows', 'xss.json'), JSON.stringify({
      id: 'flow-' + SVG, name: 'Flujo ' + IMG, description: '', tags: [],
      steps: [{ stepIndex: 0, capabilityId: 'cap-' + IMG, customLabel: 'Paso ' + SVG }, { stepIndex: 1, capabilityId: 'cap-' + SVG }],
    }));
    writeFileSync(join(defs, 'guardrails', 'xss.json'), JSON.stringify({
      id: 'GR-' + IMG, name: 'Guard ' + SVG, category: 'security', severity: 'critical', description: 'Regla ' + IMG,
      rationale: 'Motivo ' + SVG, enforcedByCapabilities: ['cap-' + IMG], remediation: 'Remediar ' + IMG, ownerSquad: 'squad ' + SVG,
    }));

    const runtime = join(root, '.qa', 'runtime');
    const run = {
      runId: 'xss-run', flowId: 'flow ' + IMG, startedAt: '2026-12-11T00:00:00Z', finishedAt: '2026-12-11T00:00:01Z',
      overallStatus: 'failed' as const, totalDurationMs: 1000,
      steps: [{ stepIndex: 0, capabilityId: 'step ' + IMG, status: 'failed' as const, durationMs: 10,
        timestamp: '2026-12-11T00:00:00Z', assertions: [], error: { message: SVG, capturedAtStepMs: 5 } }],
      environment: { gitCommit: SVG, gitBranch: '', hostOs: '', runnerFramework: '' },
      artifacts: { totalDiskUsageBytes: 0, screenshots: [] },
      lifecycle: { pinned: false, createdAt: '2026-12-11T00:00:00Z' },
    };
    const db = new QapDatabase(runtime);
    try { db.saveRun(run); } finally { db.close(); }
    // run.json enriquece la fila publicada: textos hostiles en estado, pasos y nombre de video.
    writeFileSync(join(runtime, 'runs', 'xss-run', 'run.json'), JSON.stringify({
      ...run, overallStatus: SVG,
      steps: [{ ...run.steps[0], status: IMG, durationMs: SVG }],
      artifacts: { ...run.artifacts, video: { filename: 'clip ' + IMG + '.webm', durationSec: 1, sizeBytes: 1, mimeType: 'video/webm' } },
    }));
    // Una fila cuyo run_id no podria existir como carpeta en Windows: solo se lista en la tabla.
    const raw = new DatabaseSync(join(runtime, 'qap.sqlite'));
    try {
      raw.prepare(`INSERT INTO runs (run_id, flow_id, started_at, finished_at, overall_status, total_duration_ms, git_commit)
        VALUES (?, ?, ?, ?, 'partial', 2000, ?)`).run('run ' + IMG, SVG, '2026-12-10T00:00:00Z', '2026-12-10T00:00:02Z', IMG);
    } finally { raw.close(); }

    serverInstance = await startViewerServer({ storage: createMockStorage(), accessToken, port: 0, silent: true });
    const url = serverInstance.url;
    const browser = await chromium.launch({ headless: true });
    try {
      // bypassCSP: la CSP por hash ya bloquea handlers inline; se desactiva para que la prueba
      // demuestre que la plantilla misma no interpreta datos como HTML (defensa en profundidad).
      const context = await browser.newContext({ bypassCSP: true, httpCredentials: { username: 'qap', password: accessToken } });
      const page = await context.newPage();
      await page.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
      const pageErrors: string[] = [];
      page.on('pageerror', error => pageErrors.push(error.message));

      const expectInert = async (selector: string, literals: string[]) => {
        const container = page.locator(selector);
        await expect.poll(() => container.textContent()).toContain(literals[0]);
        const text = (await container.textContent()) ?? '';
        for (const literal of literals) expect(text).toContain(literal);
        expect(await page.locator('body img, body svg').count()).toBe(0);
        expect(await page.evaluate('window.__xss')).toBeUndefined();
      };

      await openViewer(page, url);
      // 1. Arquitectura: modulo, squad, categoria y tarjetas de capacidad.
      await expectInert('#swimlanes-container', ['Modulo ' + IMG, '(mod-' + SVG + ')', 'Squad: ' + IMG, SVG,
        'Cap ' + SVG, 'Desc ' + IMG, 'cap-' + IMG, 'Raiz ' + IMG]);
      expect(await page.locator('#swimlanes-container [data-squad]').getAttribute('data-squad')).toBe(IMG);

      // 2. Drawer de capacidad (prerrequisitos, test binding y guardrails asociados).
      const card = page.locator('#swimlanes-container [data-action="capability"]').filter({ hasText: 'Cap ' + SVG });
      expect(await card.getAttribute('data-value')).toBe('cap-' + IMG);
      await card.click();
      await expectInert('#drawer-content', ['cap-' + IMG, 'mod ' + SVG, 'Desc ' + IMG, '→ cap-' + SVG,
        'Archivo: file ' + IMG, 'Id: ident ' + SVG, '🛡 GR-' + IMG + ': Guard ' + SVG, 'Regla ' + IMG]);
      expect(await page.locator('#drawer-title').textContent()).toBe('Cap ' + SVG);
      expect(await page.locator('#drawer-content code').textContent()).toBe('cap-' + IMG);

      // 3. Drawer de guardrail.
      await page.locator('#drawer-content [data-action="guardrail"]').click();
      await expectInert('#drawer-content', ['GR-' + IMG, 'Guard ' + SVG, 'Regla ' + IMG, 'Motivo ' + SVG,
        'Remediar ' + IMG, 'squad ' + SVG, '🛡 cap-' + IMG]);
      expect(await page.locator('#drawer-title').textContent()).toBe('Guardrail: GR-' + IMG);
      await page.locator('[data-action="close-drawer"]').click();

      // 4. Tuberia de flujo y selector.
      await page.locator('#tab-flow').click();
      await expectInert('#flow-pipeline-container', ['Paso ' + SVG, 'cap-' + IMG, 'cap-' + SVG]);
      const option = page.locator('#flow-select option');
      expect(await option.textContent()).toBe('Flujo ' + IMG + ' (flow-' + SVG + ')');
      expect(await option.getAttribute('value')).toBe('flow-' + SVG);

      // 5. Matriz de guardrails.
      await page.locator('#tab-guardrails').click();
      await expectInert('#guardrails-matrix', ['GR-' + IMG + ': Guard ' + SVG, 'Regla ' + IMG,
        'Justificación: Motivo ' + SVG, 'Remediar ' + IMG, 'squad ' + SVG, 'cap-' + IMG]);

      // 6. Historial de corridas.
      await page.locator('#tab-telemetry').click();
      // Las corridas llegan en otra peticion, posterior a la de definiciones.
      await page.locator('#runs-table-body [data-action="inspect"]').first().waitFor({ timeout: 10_000 });
      await expectInert('#runs-table-body', ['run ' + IMG, 'flow ' + IMG, SVG, IMG.slice(0, 7), SVG.slice(0, 7), 'xss-run']);
      const inspectButtons = await page.locator('#runs-table-body button[data-action="inspect"]').all();
      expect(await Promise.all(inspectButtons.map(button => button.getAttribute('data-value')))).toEqual(['xss-run', 'run ' + IMG]);

      // 7. Drawer de corrida: estado, pasos y video con src codificado.
      await page.locator('#runs-table-body tr').filter({ hasText: 'xss-run' }).locator('[data-action="inspect"]').click();
      // La corrida se pide al servidor: hasta que responde, el panel conserva el guardrail del paso 3, que
      // ya contiene SVG. El titulo solo cambia con la corrida cargada.
      await page.locator('#drawer-title', { hasText: 'Corrida: xss-run' }).waitFor({ timeout: 10_000 });
      await expectInert('#drawer-content', [SVG, 'step ' + IMG, IMG, SVG + 'ms']);
      expect(await page.locator('#drawer-title').textContent()).toBe('Corrida: xss-run');
      expect(await page.locator('#synced-video-player').getAttribute('src'))
        .toBe('/artifacts/xss-run/artifacts/' + encodeURIComponent('clip ' + IMG + '.webm'));

      // Margen para que cualquier onerror/onload pendiente se dispare antes de la verificacion final.
      await page.waitForTimeout(300);
      expect(await page.evaluate('window.__xss')).toBeUndefined();
      expect(pageErrors).toEqual([]);
      await context.close();
    } finally {
      await browser.close();
    }
  }, 30000);

  it('cambiar #flow-select muestra el flujo elegido y lo conserva al volver a renderizar', async () => {
    const defs = join(root, '.qa', 'definitions');
    for (const dir of ['modules', 'flows']) mkdirSync(join(defs, dir), { recursive: true });
    writeFileSync(join(defs, 'modules', 'tienda.json'), JSON.stringify({
      id: 'tienda', name: 'Tienda', category: 'core', ownerSquad: 'squad',
      capabilities: ['cap-a', 'cap-b'].map(id => ({
        id, name: id, type: 'ui-interaction', moduleId: 'tienda', emits: [], prerequisiteGroups: [],
      })),
    }));
    for (const [id, capabilityId, customLabel] of [['flujo-a', 'cap-a', 'Paso de A'], ['flujo-b', 'cap-b', 'Paso de B']]) {
      writeFileSync(join(defs, 'flows', id + '.json'), JSON.stringify({
        id, name: id, description: '', tags: [], steps: [{ stepIndex: 0, capabilityId, customLabel }],
      }));
    }
    serverInstance = await startViewerServer({ storage: createMockStorage(), accessToken, port: 0, silent: true });
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ httpCredentials: { username: 'qap', password: accessToken } });
      const pageErrors: string[] = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await openViewer(page, serverInstance.url);
      await page.locator('#tab-flow').click();
      const select = page.locator('#flow-select');
      const pipeline = page.locator('#flow-pipeline-container');
      await expect.poll(() => pipeline.textContent()).toContain('Paso de A');
      expect(await select.inputValue()).toBe('flujo-a');

      await select.selectOption('flujo-b');
      expect(await select.inputValue()).toBe('flujo-b');
      expect(await pipeline.textContent()).toContain('Paso de B');
      expect(await pipeline.textContent()).not.toContain('Paso de A');

      // Otra accion del reducer vuelve a renderizar todo: la seleccion vive en el estado, no en el DOM.
      await page.locator('#tab-telemetry').click();
      await page.locator('#tab-flow').click();
      expect(await select.inputValue()).toBe('flujo-b');
      expect(await pipeline.textContent()).toContain('Paso de B');

      // Y se puede volver al primero.
      await select.selectOption('flujo-a');
      expect(await select.inputValue()).toBe('flujo-a');
      expect(await pipeline.textContent()).toContain('Paso de A');
      expect(pageErrors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30000);
});
