import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import type { QapApplicationService } from '../application/application-service.js';
import { carriesCredential, containsKnownSecret, redactCredentials } from '../application/credential-text.js';

type Args = Record<string, unknown>;

/** Lo que no se guardó y por qué. Nunca repite el texto rechazado. */
export interface CredentialNotice {
  readonly omitido: Readonly<Record<string, unknown>>;
  readonly aviso: string;
}
export type Guarded = { readonly args: Args; readonly notice?: CredentialNotice } | { readonly refused: Args; readonly isError: boolean };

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

function* texts(value: unknown, depth = 0): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (value && typeof value === 'object' && depth < 12) for (const child of Object.values(value)) yield* texts(child, depth + 1);
}

/** Quita de lo que va a la memoria del proyecto todo texto que lleve una credencial. */
export async function withoutCredentials(name: 'qap_rules_set' | 'qap_context_ingest', args: Args,
  service: QapApplicationService | undefined, root: string | undefined): Promise<Guarded> {
  const secrets = await knownSecrets(service, root);
  const secret = (value: string) => containsKnownSecret(value, secrets) || carriesCredential(value);
  const carries = (value: unknown) => [...texts(value)].some(secret);

  if (name === 'qap_context_ingest') {
    const { docContent, ...rest } = args;
    if ([...texts(rest.propuesta)].some(value => redactCredentials(value, secrets).count > 0)) return { refused: { status: 'blocked', code: 'sensitive_text_rejected', persistence: 'not_attempted', mensaje: WARNING }, isError: true };
    if (typeof docContent !== 'string') return { args };
    const { text, count } = redactCredentials(docContent, secrets);
    return count === 0 ? { args } : { args: { ...args, docContent: text }, notice: { omitido: { fragmentos: count }, aviso: WARNING } };
  }

  const { rules } = args;
  const others = Object.entries(args).filter(([key]) => !['rules', 'targetPath', 'module'].includes(key)).map(([, value]) => value);
  if (carries(others)) return { refused: { status: 'blocked', code: 'sensitive_text_rejected', persistence: 'not_attempted', mensaje: WARNING }, isError: true };
  if (!Array.isArray(rules)) return { args };
  const rejected = rules.flatMap((rule, index) => carries(rule) ? [index] : []);
  if (rejected.length === 0) return { args };
  const notice = { omitido: { reglas: rejected }, aviso: WARNING };
  // No es un fallo: el agente debe seguir explorando.
  if (rejected.length === rules.length) return { refused: { status: 'partial', code: 'sensitive_text_rejected', persistence: 'not_attempted', reglas: [], ...notice }, isError: false };
  return { args: { ...args, rules: rules.filter((_rule, index) => !rejected.includes(index)) }, notice };
}

export function withNotice(result: CallToolResult, notice: CredentialNotice): CallToolResult {
  const [first, ...rest] = result.content;
  if (first?.type !== 'text') return result;
  try {
    const payload = JSON.parse(first.text) as Args;
    return { ...result, content: [{ ...first, text: JSON.stringify({ ...payload, ...notice }) }, ...rest] };
  } catch { return result; }
}
