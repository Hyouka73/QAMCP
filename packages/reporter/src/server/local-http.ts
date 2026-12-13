import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const LOOPBACK = '127.0.0.1';

export function allowLocalRead(req: IncomingMessage, res: ServerResponse, port: number): boolean {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  const host = `${LOOPBACK}:${port}`;
  const { origin, 'sec-fetch-site': site } = req.headers;
  if (req.socket.remoteAddress !== LOOPBACK || req.headers.host !== host ||
      (origin !== undefined && origin !== `http://${host}`) ||
      (site !== undefined && site !== 'same-origin' && site !== 'none')) {
    res.writeHead(403).end();
    return false;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return false;
  }
  return true;
}

export function localViewerAuthorization(accessToken = process.env.QAP_VIEWER_ACCESS_TOKEN) {
  if (!accessToken || !/^[A-Za-z0-9_-]{32,128}$/.test(accessToken)) {
    throw new Error('Visor deshabilitado. El operador local debe configurar QAP_VIEWER_ACCESS_TOKEN.');
  }
  const hash = (value: string) => createHash('sha256').update(value).digest();
  const expected = hash('Basic ' + Buffer.from('qap:' + accessToken, 'utf8').toString('base64'));
  return (req: IncomingMessage, res: ServerResponse): boolean => {
    if (timingSafeEqual(expected, hash(req.headers.authorization ?? ''))) return true;
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="QAP local", charset="UTF-8"' }).end();
    return false;
  };
}
