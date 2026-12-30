import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { carriesCredential, containsKnownSecret, namesSecret, redactCredentials } from '@qap/shared';

import type { QapApplicationService } from '../application/application-service.js';

type Args = Record<string, unknown>;

/** Lo que no se guardó y por qué. Nunca repite el texto rechazado. */
export interface CredentialNotice {
  readonly omitido: Readonly<Record<string, unknown>>;
  readonly aviso: string;
}
export type Guarded = { readonly args: Args; readonly notice?: CredentialNotice } | { readonly refused: Args; readonly isError: boolean };

/** Ocupa el sitio de un motivo que llevaba una credencial: la sección se visita igual. */
export const COVERED_REASON = 'motivo tapado';

const WARNING = 'Parece contener una contraseña, un código o un acceso, así que QAP no lo ha guardado. Sigue con lo demás. ' +
  'Si era una regla, vuelve a escribirla sin ningún valor y con palabras sencillas.';

/** Secretos de las cuentas de este proyecto. Si el almacén está cerrado, queda la revisión del texto. */
async function knownSecrets(service: QapApplicationService | undefined, root: string | undefined): Promise<string[]> {
  const secrets: string[] = [];
  try {
    const project = root === undefined ? undefined : service?.findActiveProjectByRoot(root);
    if (!service || !project || !service.authority.check(project.project_id, 'access', { root_path: project.canonical_root }, undefined, Date.now(), false).allowed) return secrets;
    for (const { profile_id } of service.resumeProject(project.project_id, { readOnly: true }).profiles) {
      try {
        const saved = await service.readProfileSecret(project.project_id, profile_id);
        secrets.push(...[saved?.password, saved?.token].filter((item): item is string => typeof item === 'string'));
      } catch { /* Una cuenta que no se puede leer no impide comparar las demás. */ }
    }
  } catch { /* Sin proyecto legible no hay con qué comparar. */ }
  return secrets;
}

/**
 * Direcciones, identificadores y selectores: no son frases. Es una lista cerrada: un argumento nuevo se revisa
 * mientras nadie lo ponga aquí, y `memory-guard.test.ts` obliga a declararlo.
 */
export const NOT_PROSE: ReadonlySet<string> = new Set([
  'targetPath', 'source_targetPath', 'canonical_root', 'source_root', 'docPath', 'path', 'ruta_hint', 'route_pathname', 'login_route', 'verification_route',
  'cursor', 'project_id', 'confirmation_token', 'import_id', 'grant_id', 'candidate_id', 'discrepancy_id', 'revision_id', 'backup_id', 'reset_id', 'conversation_id',
  'discovery_revision_id', 'executionId', 'contract_id', 'expected_sha256', 'device_id', 'delimiter',
  'selector', 'assert_selector', 'form_selectors', 'post_login_condition',
]);
/** Lo que se manda a un dispositivo o a un servicio, o su contrato técnico: no es conocimiento del proyecto. */
export const NOT_MEMORY: Readonly<Record<string, readonly string[]>> = {
  qap_mobile: ['selector', 'text', 'events', 'serialized_plan'], qap_utcp: ['source', 'contract', 'args', 'sensitive_args'],
  // El único sitio donde la persona da su cuenta y su contraseña. El servidor las aparta antes de llegar aquí y las guarda
  // en el almacén cifrado, no en la memoria.
  qap_start: ['username', 'password'],
};
const FOLDERS = new Set(['targetPath', 'source_targetPath', 'canonical_root', 'source_root', 'docPath']);
/** Un selector o una ruta no son varias palabras seguidas; si lo parecen, se leen como una frase. */
const SENTENCE = /^[^#[\]>=~+*()/\\]*\p{L}\s+[^#[\]>=~+*()/\\]*\p{L}\s+\S/u;
/** Nombres cortos: se revisa la frase, pero no se comparan con las contraseñas guardadas (una cuenta «ventas» puede tener esa clave). */
const LABELS = new Set(['username', 'profile', 'source_profile', 'alias', 'aliases', 'role', 'scenario', 'scenarios', 'module', 'module_key', 'modules', 'tenant_id', 'environment', 'env', 'env_name', 'application_id', 'action', 'decision', 'source', 'status', 'type', 'view']);

/** Usuario y contraseña, o un parámetro secreto, dentro de una dirección. */
const SECRET_URL = /:\/\/[^\s/@]*:[^\s/@]+@|[?&#;](?:pass\w*|pwd|contrase\S*?|clave|nip|pin|token|access_token|api_?key|secret|otp)=[^&\s]/iu;
const ADDRESS = /\b[a-z][a-z\d+.-]*:\/\/\S+/giu;
const PLACEHOLDER = /^\s*(?:\$?\{\{?[^{}]*\}?\}|<[^<>]*>|\$[A-Z_]+)\s*$/;

interface Text { readonly field: string; readonly value: string; readonly label: boolean }

/** Todo texto que llega en una llamada, con su lugar y con lo que lo nombra. */
function* texts(value: unknown, field = '', name = '', beside = '', depth = 0): Generator<Text> {
  if (NOT_PROSE.has(name)) {
    for (const item of strings(value)) if (!FOLDERS.has(name) && (SENTENCE.test(item) || SECRET_URL.test(item))) yield { field, value: SECRET_URL.test(item) ? 'contraseña: x1' : item, label: true };
    return;
  }
  if (typeof value === 'string') {
    if (SECRET_URL.test(value)) yield { field, value: 'contraseña: x1', label: true };
    const prose = value.replace(ADDRESS, ' ');
    yield { field, value: prose, label: LABELS.has(name) };
    // {"clave": "girasol"}, o un paso que escribe en el campo de la contraseña.
    if (!PLACEHOLDER.test(value) && (namesSecret(name.replace(/[_-]/g, ' ')) || (['value', 'text'].includes(name) && namesSecret(beside)))) yield { field, value: `contraseña: ${prose}`, label: true };
    return;
  }
  if (!value || typeof value !== 'object') return;
  // Más hondo no se ha mirado, así que no se guarda.
  if (depth >= 24) { yield { field, value: 'contraseña: x1', label: true }; return; }
  const near = Array.isArray(value) ? '' : strings(value).filter((item): item is string => item.length < 300).join(' ').replace(/[^\p{L}\d]+/gu, ' ');
  for (const [key, child] of Object.entries(value)) {
    const place = Array.isArray(value) ? `${field}[]` : field ? `${field}.${key}` : key;
    // «confirmation_token» es el nombre de un argumento, no una frase.
    if (!Array.isArray(value) && !/^[\w-]{1,60}$/.test(key)) yield { field: place, value: key, label: true };
    yield* texts(child, place, Array.isArray(value) ? name : key, near, depth + 1);
  }
}
const readable = (path: string) => { try { const plain = decodeURIComponent(path); return plain === path ? path : `${path} ${plain}`; } catch { return path; } };
/** Los textos que cuelgan directamente de un objeto. */
function strings(value: unknown): string[] {
  return typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).filter((item): item is string => typeof item === 'string') : [];
}

/**
 * Único paso hacia la memoria: ninguna herramienta recibe un texto que no haya pasado por aquí, se guarde o no. En un
 * lote de reglas, en un documento y en el motivo de una visita quita solo lo que lleva una credencial; en lo demás,
 * rechaza la llamada entera.
 */
export async function withoutCredentials(name: string, args: Args, service: QapApplicationService | undefined, root: string | undefined): Promise<Guarded> {
  const secrets = await knownSecrets(service, root);
  const strict = name === 'qap_rules_set';
  const hit = ({ value, label }: Text) => (!label && containsKnownSecret(value, secrets)) || (strict && carriesCredential(value)) || redactCredentials(value).count > 0;
  const refusal = (field: string): Guarded =>
    ({ refused: { status: 'blocked', code: 'sensitive_text_rejected', persistence: 'not_attempted', ...(field ? { campo: field } : {}), mensaje: WARNING }, isError: true });

  if (name === 'qap_discover' && Array.isArray(args.visit)) {
    const covered: number[] = [];
    const visit = (args.visit as unknown[]).map((item, index) => {
      if (!item || typeof item !== 'object' || !('reason' in item) || typeof item.reason !== 'string' || ![...texts(item.reason, 'reason', 'reason')].some(hit)) return item;
      covered.push(index);
      return { ...item, reason: COVERED_REASON };
    });
    // La dirección sí se usa: con una contraseña del proyecto o una frase que la diga no se sigue, y tampoco se repite en la respuesta.
    const inPath = (path: string) => { const text = readable(path); return containsKnownSecret(text, secrets) || (/\s/.test(text.trim()) && redactCredentials(text.replaceAll('/', ' ')).count > 0); };
    if (visit.some(item => item && typeof item === 'object' && 'path' in item && typeof item.path === 'string' && inPath(item.path))) return refusal('visit[].path');
    if (covered.length) {
      const rest = await withoutCredentials(name, { ...args, visit }, service, root);
      return 'refused' in rest ? rest : { args: rest.args, notice: { omitido: { motivos: covered }, aviso: WARNING } };
    }
  }

  const { rules, docContent, ...remaining } = args;
  const others = Object.fromEntries(Object.entries(remaining).filter(([key]) => !(Object.hasOwn(NOT_MEMORY, name) && NOT_MEMORY[name].includes(key))));
  const batch = strict && Array.isArray(rules) ? rules as unknown[] : undefined;
  const document = name === 'qap_context_ingest' && typeof docContent === 'string' ? docContent : undefined;
  const rest = { ...others, ...(batch || rules === undefined ? {} : { rules }), ...(document !== undefined || docContent === undefined ? {} : { docContent }) };
  for (const text of texts(rest)) if (hit(text)) return refusal(/^[\w[\]]{1,40}(?:\.[\w[\]]{1,40})*(?=\.|$)/.exec(text.field)?.[0] ?? '');

  if (document !== undefined) {
    const { text, count } = redactCredentials(document, secrets);
    return count === 0 ? { args } : { args: { ...args, docContent: text }, notice: { omitido: { fragmentos: count }, aviso: WARNING } };
  }
  if (!batch) return { args };
  const rejected = batch.flatMap((rule, index) => [...texts(rule)].some(hit) ? [index] : []);
  if (rejected.length === 0) return { args };
  const notice = { omitido: { reglas: rejected }, aviso: WARNING };
  // No es un fallo: el agente debe seguir explorando.
  if (rejected.length === batch.length) return { refused: { status: 'partial', code: 'sensitive_text_rejected', persistence: 'not_attempted', reglas: [], ...notice }, isError: false };
  return { args: { ...args, rules: batch.filter((_rule, index) => !rejected.includes(index)) }, notice };
}

export function withNotice(result: CallToolResult, notice: CredentialNotice): CallToolResult {
  const [first, ...rest] = result.content;
  if (first?.type !== 'text') return result;
  try {
    const payload = JSON.parse(first.text) as Args;
    return { ...result, content: [{ ...first, text: JSON.stringify({ ...payload, ...notice }) }, ...rest] };
  } catch { return result; }
}
