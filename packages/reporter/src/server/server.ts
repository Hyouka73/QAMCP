import { createHash } from 'node:crypto';
import { closeSync, createReadStream, fstatSync, readdirSync, lstatSync, realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { extname } from 'node:path';

import type { IStorage } from '@qap/engine';
import { validateDefinitions } from '@qap/knowledge';
import { redactSensitiveTexts } from '@qap/shared';

import { buildKnowledgeGraph } from '../graph/graph-builder.js';
import { getTemplateHtml } from '../template/index.js';
import { QapDatabase } from '../persistence/sqlite-client.js';
import { allowLocalRead, localViewerAuthorization, LOOPBACK } from './local-http.js';
import { assertViewerTree, openViewerFile, VIEWER_ID, viewerPath } from './viewer-files.js';

export interface ViewerServerOptions {
  storage: IStorage;
  port?: number;
  host?: string;
  silent?: boolean;
  accessToken?: string;
}

export interface ViewerServerInstance {
  server: Server;
  port: number;
  host: string;
  url: string;
  close: () => Promise<void>;
}

const EXECUTIONS = ['.qa', 'executions'] as const;
const RUNTIME = ['.qa', 'runtime'] as const;
const REPORT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  xml: 'application/xml',
  json: 'application/json; charset=utf-8',
};
const MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};
const REPORT_POLICY = "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; " +
  "style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'";

function json(res: ServerResponse, value: unknown, head: boolean): void {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(head ? undefined : JSON.stringify(value));
}

function byteRange(value: string, size: number): { start: number; end: number } | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2]) || size === 0) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) return;
  return { start, end };
}

function streamFile(req: IncomingMessage, res: ServerResponse, fd: number, type: string): void {
  const size = fstatSync(fd).size;
  const video = type.startsWith('video/');
  const requestedRange = video ? req.headers.range : undefined;
  const range = requestedRange ? byteRange(requestedRange, size) : undefined;
  if (requestedRange && !range) {
    closeSync(fd);
    res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
    return;
  }
  res.setHeader('Content-Type', type);
  if (video) res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Length', range ? range.end - range.start + 1 : size);
  if (range) res.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size);
  res.writeHead(range ? 206 : 200);
  if (req.method === 'HEAD') {
    closeSync(fd);
    res.end();
    return;
  }
  const stream = createReadStream('', { fd, ...range });
  stream.once('error', () => res.destroy());
  res.once('close', () => stream.destroy());
  stream.pipe(res);
}

function withRunDatabase<T>(root: string, read: (db: QapDatabase) => T): T | undefined {
  if (!viewerPath(root, [...RUNTIME, 'qap.sqlite'])) return;
  viewerPath(root, [...RUNTIME, 'qap.sqlite-wal']);
  viewerPath(root, [...RUNTIME, 'qap.sqlite-shm']);
  const db = new QapDatabase(viewerPath(root, RUNTIME)!, false, { readOnly: true });
  try { return read(db); } finally { db.close(); }
}

function reportCatalog(root: string) {
  const directory = viewerPath(root, EXECUTIONS);
  const reports = new Map<string, { executionId: string; formats: string[]; generated_at: string }>();
  if (!directory) return [];
  for (const entry of readdirSync(directory)) {
    const match = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.report\.(html|md|xml|json)$/.exec(entry);
    if (!match) continue;
    try {
      const path = viewerPath(root, [...EXECUTIONS, entry]);
      if (!path) continue;
      const info = lstatSync(path);
      if (!info.isFile()) continue;
      const [, executionId, format] = match;
      const timestamp = info.mtime.toISOString();
      const record = reports.get(executionId) ?? { executionId, formats: [], generated_at: timestamp };
      record.formats.push(format);
      if (record.generated_at < timestamp) record.generated_at = timestamp;
      reports.set(executionId, record);
    } catch { /* Never list an unsafe file. */ }
  }
  return [...reports.values()];
}

/** Read-only viewer bound to a single, explicit loopback address. */
export async function startViewerServer(options: ViewerServerOptions): Promise<ViewerServerInstance> {
  if (options.host && options.host !== 'localhost' && options.host !== LOOPBACK) {
    throw new Error('El visor de QAP solo se admite en loopback.');
  }
  const authorize = localViewerAuthorization(options.accessToken);
  const { storage } = options;
  const projectRoot = realpathSync(storage.getProjectRoot());
  const preferredPort = options.port ?? 9280;
  const host = LOOPBACK;
  const silent = options.silent ?? false;
  const template = getTemplateHtml().replace(/\r\n?/g, '\n');
  const scripts = Array.from(template.matchAll(/<script>([\s\S]*?)<\/script>/g),
    match => "'sha256-" + createHash('sha256').update(match[1]).digest('base64') + "'");
  const templatePolicy = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
    "connect-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; script-src " +
    (scripts.join(' ') || "'none'");

  const requestListener = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!allowLocalRead(req, res, req.socket.localPort ?? 0) || !authorize(req, res)) return;
    const head = req.method === 'HEAD';
    const pathname = req.url ?? '';
    // Origin-form routes only. Catalog identifiers never require percent encoding.
    if (!/^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]*$/.test(pathname) ||
        pathname.split('/').some(segment => segment === '.' || segment === '..')) {
      res.writeHead(400).end();
      return;
    }
    if (pathname === '/' || pathname === '/index.html' || pathname === '/graph-view') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': templatePolicy });
      res.end(head ? undefined : template);
      return;
    }
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    if (pathname === '/api/definitions') {
      const parts = ['.qa', 'definitions'];
      assertViewerTree(projectRoot, parts);
      const definitions = viewerPath(projectRoot, parts);
      const defs = definitions ? validateDefinitions(definitions) :
        { valid: false, modules: [], flows: [], capabilities: [], guardrails: [], errors: [] };
      json(res, { success: true, ...redactSensitiveTexts(defs), errors: defs.errors.map(() => 'Definición no válida') }, head);
      return;
    }
    if (pathname === '/api/graph') {
      for (const dir of ['project', 'modules', 'flows', 'executions']) assertViewerTree(projectRoot, ['.qa', dir]);
      json(res, redactSensitiveTexts(await buildKnowledgeGraph(storage)), head);
      return;
    }
    if (pathname === '/api/runs') {
      const runs = withRunDatabase(projectRoot, db => db.listRuns()) ?? [];
      json(res, { success: true, count: runs.length, runs: redactSensitiveTexts(runs) }, head);
      return;
    }
    const runId = pathname.startsWith('/api/runs/') ? pathname.slice('/api/runs/'.length) : '';
    if (VIEWER_ID.test(runId)) {
      assertViewerTree(projectRoot, [...RUNTIME, 'runs', runId]);
      const run = withRunDatabase(projectRoot, db => db.getRun(runId));
      if (run) {
        json(res, { success: true, run: redactSensitiveTexts(run) }, head);
        return;
      }
    }
    if (pathname === '/api/reports') {
      const reports = reportCatalog(projectRoot);
      json(res, { success: true, count: reports.length, reports }, head);
      return;
    }
    const report = /^\/api\/reports\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})\/(html|md|xml|json)$/.exec(pathname);
    if (report) {
      const [, id, format] = report;
      const fd = openViewerFile(projectRoot, [...EXECUTIONS, id + '.report.' + format]);
      if (fd !== undefined) {
        if (format === 'html') res.setHeader('Content-Security-Policy', REPORT_POLICY);
        if (format === 'xml') res.setHeader('Content-Disposition', 'attachment');
        streamFile(req, res, fd, REPORT_TYPES[format]);
        return;
      }
    }
    const artifact = /^\/artifacts\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})\/artifacts\/([A-Za-z0-9][A-Za-z0-9._-]{0,159})$/.exec(pathname);
    if (artifact) {
      const [, id, filename] = artifact;
      const type = MEDIA_TYPES[extname(filename)];
      const runParts = [...RUNTIME, 'runs', id];
      if (type) {
        assertViewerTree(projectRoot, runParts);
        const cataloged = withRunDatabase(projectRoot, db => db.getRunRow(id) && db.getRun(id));
        const manifest = cataloged && cataloged.artifacts;
        const path = [...runParts, 'artifacts', filename];
        const declared = [manifest ? manifest.video?.filename : undefined,
          ...(manifest ? manifest.screenshots.map(shot => shot.filename) : [])];
        if (declared.some(value => value === filename || value === path.join('/'))) {
          const fd = openViewerFile(projectRoot, path);
          if (fd !== undefined) {
            streamFile(req, res, fd, type);
            return;
          }
        }
      }
    }
    res.writeHead(404).end();
  };

  return new Promise((resolve, reject) => {
    let currentPort = preferredPort;
    let hasRetried = false;

    const server = createServer((req, res) => {
      void requestListener(req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else res.writeHead(403).end();
      });
    });

    const tryListen = (portToTry: number): void => {
      server.listen(portToTry, host);
    };

    server.on('listening', () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr !== null ? addr.port : currentPort;
      const url = `http://${host}:${actualPort}`;

      if (!silent) {
        console.error(`[QAP Viewer] Knowledge Graph 2D & Memory Viewer activo en: ${url}`);
        console.error('Pulse Ctrl+C para detener el servidor.');
      }

      const instance: ViewerServerInstance = {
        server,
        port: actualPort,
        host,
        url,
        close: () => {
          return new Promise<void>((closeResolve, closeReject) => {
            server.close((err) => {
              if (err) closeReject(err);
              else closeResolve();
            });
          });
        },
      };

      resolve(instance);
    });

    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        if (!hasRetried) {
          hasRetried = true;
          const fallbackPort = currentPort === 9280 ? 9281 : currentPort + 1;
          if (!silent) {
            console.warn(`Puerto ${currentPort} en uso. Intentando en ${fallbackPort}...`);
          }
          currentPort = fallbackPort;
          tryListen(fallbackPort);
          return;
        }
        if (!silent) {
          console.error(`Puerto ${currentPort} en uso y reintento fallido.`);
        }
      }
      reject(err);
    });

    tryListen(currentPort);
  });
}
