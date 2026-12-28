import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';

import type { QapApplicationService } from '../application/application-service.js';
import { redactCredentials } from '../application/credential-text.js';
import { resolveContainedPath } from '../application/safe-storage.js';
import type { SiguienteAccion } from '../guidance.js';

export function documentAction(docId: string): SiguienteAccion {
  return { tipo: 'trabajo', tool: 'qap_context_set',
    parametros: { source_of_truth: { type: 'prd', ref: docId, source: 'inferred', declared: false }, source: 'inferred' },
    descripcion: 'Reutiliza la referencia del proyecto como propuesta documental. No confirma reglas ni concede permisos.' };
}

// Fixed root file only. Never follow a document reference, command, URL or include.
export function investigateReadme(root: string) {
  try {
    const path = resolveContainedPath(root, 'README.md');
    const fd = openSync(path, 'r');
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 512 * 1024) return;
      const body = readFileSync(fd, 'utf8');
      const local = new Set(body.match(/http:\/\/127\.0\.0\.1:\d{1,5}(?:\/[\w/-]*)?(?=[)\s]|$)/g));
      const location = local.size === 1 ? new URL([...local][0]).href : undefined;
      const anonymous = /no requiere (?:cuenta|autenticación)|sin iniciar sesión|no login required/i.test(body);
      const login = /requiere iniciar sesión|login required|iniciar sesión con/i.test(body.replace(/no login required/gi, ''));
      return { body, sha: createHash('sha256').update(body).digest('hex'), location,
        access_hint: login && anonymous ? 'conflict' : anonymous ? 'anonymous' : login ? 'login' : 'unknown' };
    } finally { closeSync(fd); }
  } catch { return; }
}

export function indexReadme(service: QapApplicationService, projectId: string, root: string) {
  const doc = investigateReadme(root);
  if (!doc) return;
  // El README es de la carpeta, pero lo que QAP guarda de él pasa por el mismo filtro que todo lo demás.
  const { text: body, count } = redactCredentials(doc.body);
  const sha = count === 0 ? doc.sha : createHash('sha256').update(body).digest('hex');
  const existing = service.listIngestedDocuments(projectId).find(d => d.sha256 === sha);
  const row = existing ?? service.saveIngestedDocument({
    projectId, sourceRef: 'README.md', format: 'md', rawContent: body, analyzedBy: 'heuristic',
    proposalOnly: true, extracted: { roles: [], routes: [], critical_flows: [] },
  });
  return { doc_id: row.doc_id, reused: Boolean(existing), status: 'proposal', access_hint: doc.access_hint };
}
