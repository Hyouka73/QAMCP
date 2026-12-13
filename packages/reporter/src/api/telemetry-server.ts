import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { URL } from 'node:url';

import { QapDatabase } from '../persistence/sqlite-client.js';
import { allowLocalRead, localViewerAuthorization, LOOPBACK } from '../server/local-http.js';
import { assertViewerTree, VIEWER_ID } from '../server/viewer-files.js';
import { realpathSync } from 'node:fs';
import type { RunFilterOptions } from '../types.js';

export interface TelemetryServerOptions {
  runtimeDir: string;
  memoryOnly?: boolean;
  accessToken?: string;
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

/**
 * Servidor HTTP ligero para la API Local de Telemetría (QAP v3.0 Fase 2).
 */
export class TelemetryServer {
  private server: http.Server;
  private db: QapDatabase;
  private runtimeDir: string;
  private authorize: ReturnType<typeof localViewerAuthorization>;

  constructor(options: TelemetryServerOptions) {
    this.authorize = localViewerAuthorization(options.accessToken);
    this.runtimeDir = options.runtimeDir;
    this.db = new QapDatabase(options.runtimeDir, options.memoryOnly ?? false);

    this.server = http.createServer((req, res) => {
      this.handleRequest(req, res).catch(() => {
        sendJson(res, 500, {
          success: false,
          error: 'Telemetry unavailable',
        });
      });
    });
  }

  getDatabase(): QapDatabase {
    return this.db;
  }

  getRuntimeDir(): string {
    return this.runtimeDir;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!allowLocalRead(req, res, req.socket.localPort ?? 0) || !this.authorize(req, res)) return;
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = req.method?.toUpperCase();

    // 1. GET /api/runs (listado con filtros)
    if (pathname === '/api/runs' && method === 'GET') {
      const filters: RunFilterOptions = {};
      const flowId = parsedUrl.searchParams.get('flowId');
      if (flowId) filters.flowId = flowId;

      const status = parsedUrl.searchParams.get('status');
      if (status === 'passed' || status === 'failed' || status === 'partial') {
        filters.status = status;
      }

      const limit = parsedUrl.searchParams.get('limit');
      if (limit) filters.limit = parseInt(limit, 10);

      const offset = parsedUrl.searchParams.get('offset');
      if (offset) filters.offset = parseInt(offset, 10);

      const runs = this.db.listRuns(filters);
      sendJson(res, 200, { success: true, count: runs.length, runs });
      return;
    }

    // 3. Rutas paramétricas sobre /api/runs/:runId
    const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
    if (runMatch) {
      const runId = runMatch[1];
      if (!VIEWER_ID.test(runId)) { res.writeHead(400).end(); return; }

      if (method === 'GET') {
        assertViewerTree(realpathSync(this.runtimeDir), ['runs', runId]);
        const run = this.db.getRun(runId);
        if (!run) {
          sendJson(res, 404, { success: false, error: `Run no encontrado: ${runId}` });
          return;
        }
        sendJson(res, 200, { success: true, run });
        return;
      }

    }

    // Ruta no encontrada
    sendJson(res, 404, { success: false, error: `Ruta no encontrada: ${pathname}` });
  }

  async listen(port = 0): Promise<number> {
    return new Promise((resolve) => {
      this.server.listen(port, LOOPBACK, () => {
        const address = this.server.address();
        const actualPort = typeof address === 'object' && address ? address.port : port;
        resolve(actualPort);
      });
    });
  }

  async close(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.close((err) => {
        try {
          this.db.close();
        } catch {
          // Continuar
        }
        if (err) reject(err);
        else resolve();
      });
    });
  }
}
