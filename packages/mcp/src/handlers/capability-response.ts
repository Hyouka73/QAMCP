import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import type { CapabilityName, CapabilityUnavailable, PortFailure } from '../ports/index.js';

import { withoutControl } from './capability-arguments.js';
import { result } from './state-services.js';

export const MAX_RESPONSE_CHARS = 262_144;
const MAX_REASON_CHARS = 500;
const MAX_DETAIL_CHARS = 200;
/** Valor individual a partir del cual se sustituye por su tamaño. */
const MAX_VALUE_CHARS = 2_000;
/** Lo mismo para un valor que se repite en una lista: compacto y tal como se escribe, sangrado. */
const MAX_LISTED_CHARS = 16_384;
const MAX_LISTED_INDENTED_CHARS = 65_536;

type JsonRecord = Record<string, unknown>;

export type Unlock =
  | { readonly mecanismo: 'local_host'; readonly descripcion: string }
  | { readonly tool: string; readonly descripcion: string };

/** Cómo se responde un código: quién puede resolverlo y si tiene sentido repetir la llamada. */
export interface FailureClass {
  readonly status: 'blocked' | 'error';
  readonly category: 'human_authorization' | 'missing_information' | 'technical_error';
  readonly retryable: boolean;
  readonly unlock?: Unlock;
}

export const operator = (descripcion: string): Unlock => ({ mecanismo: 'local_host', descripcion });
export const tool = (name: string, descripcion: string): Unlock => ({ tool: name, descripcion });

export const TECHNICAL_ERROR: FailureClass = { status: 'error', category: 'technical_error', retryable: false };
export const BAD_REQUEST: FailureClass = { status: 'error', category: 'missing_information', retryable: false };

/** Éxito. `lists` son las listas recortables, en el orden en que se sacrifican. */
export function success(action: string, data: JsonRecord, lists: readonly string[] = []): CallToolResult {
  return bounded({ status: 'success', action, ...data }, lists, false);
}

export interface Failure {
  readonly capability: CapabilityName;
  readonly code: string;
  readonly message: string;
  readonly details?: PortFailure<string>['details'];
  /** Rutas del host que no deben salir en los textos. */
  readonly hidden?: readonly string[];
  readonly extra?: JsonRecord;
}

export function failed(kind: FailureClass, failure: Failure, lists: readonly string[] = []): CallToolResult {
  const { capability, code, message, details, hidden = [], extra = {} } = failure;
  const { status, category, retryable, unlock } = kind;
  return bounded({
    status, category, code, capability, razon: publicText(message, hidden, MAX_REASON_CHARS), retryable,
    ...(details ? { details: publicDetails(details, hidden) } : {}),
    ...(unlock ? { desbloquear_con: unlock } : {}),
    ...extra,
  }, lists, true);
}

const SECTIONS: Readonly<Record<CapabilityName, { readonly section: string; readonly missing: string }>> = {
  utcp: { section: 'utcp', missing: 'El host no ha configurado UTCP.' },
  mobile_automation: { section: 'mobile', missing: 'El host no ha configurado la automatización móvil.' },
  document_validation: { section: 'document_validation', missing: 'El host no ha configurado la validación de documentos.' },
};

/** La respuesta es la misma si falta la sección o si no incluye el workspace: no revela el acceso de otros proyectos. */
export function notAvailable(capability: CapabilityName, reason: CapabilityUnavailable['reason']): CallToolResult {
  const { section, missing } = SECTIONS[capability];
  if (reason === 'invalid_configuration') {
    return failed(
      { status: 'blocked', category: 'technical_error', retryable: false,
        unlock: operator(`Corrige la sección ${section} de capabilities.json y reinicia el servidor MCP.`) },
      { capability, code: reason, message: `La sección ${section} de la configuración del host no es válida.` },
    );
  }
  return failed(
    { status: 'blocked', category: 'human_authorization', retryable: false, unlock: operator(
      `El operador debe añadir la sección ${section} a capabilities.json en el directorio de datos del host, con este workspace en project_roots, `
      + 'y reiniciar el servidor MCP. No se puede configurar desde argumentos de la herramienta.') },
    { capability, code: reason, message: missing },
  );
}

export function busy(capability: CapabilityName): CallToolResult {
  return failed({ status: 'blocked', category: 'technical_error', retryable: true },
    { capability, code: 'capability_busy', message: 'Hay demasiadas llamadas en curso de esta capacidad en el workspace.' });
}

export function cancelled(capability: CapabilityName, retryable: boolean, extra?: JsonRecord): CallToolResult {
  return failed({ ...TECHNICAL_ERROR, retryable }, { capability, code: 'cancelled', message: 'La llamada se canceló.', extra });
}

/** Códigos de `ports/workspace-confinement.ts`, comunes a documentos y capturas. */
export function classifyFileFailure(code: string): FailureClass | null {
  switch (code) {
    case 'path_invalid':
    case 'path_not_found':
    case 'file_too_large':
      return BAD_REQUEST;
    case 'path_outside_workspace':
      return { status: 'blocked', category: 'missing_information', retryable: false };
    case 'workspace_unavailable':
      return { status: 'blocked', category: 'technical_error', retryable: true };
    case 'file_unreadable':
      return { ...TECHNICAL_ERROR, retryable: true };
    default:
      return null;
  }
}

/** Sustituye por su tamaño un valor cuya serialización supere 2000 caracteres. */
export function orOmitted(value: unknown): unknown {
  const chars = (JSON.stringify(value) ?? '').length;
  return chars > MAX_VALUE_CHARS ? { omitted: true, chars } : value;
}

/** Un valor anidado crece decenas de veces al sangrarlo: se mide cada uno antes de serializar la lista completa. */
export function orOmittedInList(value: unknown): unknown {
  const chars = (JSON.stringify(value) ?? '').length;
  return chars > MAX_LISTED_CHARS || size(value) > MAX_LISTED_INDENTED_CHARS ? { omitted: true, chars } : value;
}

export const clip = (value: string): string => value.slice(0, MAX_VALUE_CHARS);

function publicText(text: string, hidden: readonly string[], max: number): string {
  let clean = withoutControl(text);
  // Las más largas primero: una ruta puede ser prefijo de otra.
  for (const path of [...hidden].filter((item) => item !== '').sort((a, b) => b.length - a.length)) {
    const literal = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    clean = clean.replace(new RegExp(literal, process.platform === 'win32' ? 'gi' : 'g'), '<ruta del host>');
  }
  return clean.slice(0, max);
}

function publicDetails(details: NonNullable<Failure['details']>, hidden: readonly string[]): JsonRecord {
  return Object.fromEntries(Object.entries(details)
    .map(([key, value]) => [key, typeof value === 'string' ? publicText(value, hidden, MAX_DETAIL_CHARS) : value]));
}

/** Tal como la escribe `result`, que sangra el JSON. Si compacto ya no cabe, no se sangra: podría superar la longitud máxima de una cadena. */
function size(value: unknown): number {
  const compact = JSON.stringify(value).length;
  return compact > MAX_RESPONSE_CHARS ? compact : JSON.stringify(value, null, 2).length;
}

function bounded(value: JsonRecord, lists: readonly string[], isError: boolean): CallToolResult {
  if (size(value) <= MAX_RESPONSE_CHARS) return result(value, isError);
  const main = value[lists[0] ?? ''];
  let current: JsonRecord = { ...value, truncated: true, ...(Array.isArray(main) && value.total === undefined ? { total: main.length } : {}) };
  for (const name of lists) {
    const items = current[name];
    if (!Array.isArray(items)) continue;
    let fits = 0;
    let excess = items.length + 1;
    while (excess - fits > 1) {
      const middle = Math.floor((fits + excess) / 2);
      if (size({ ...current, [name]: items.slice(0, middle) }) <= MAX_RESPONSE_CHARS) fits = middle;
      else excess = middle;
    }
    current = { ...current, [name]: items.slice(0, fits) };
    if (size(current) <= MAX_RESPONSE_CHARS) return result(current, isError);
  }
  // Ni sin listas cabe: un único valor es enorme (p. ej. los `inputs` de un contrato).
  return result(omitLarge(current, 2), isError);
}

function omitLarge(value: JsonRecord, depth: number): JsonRecord {
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    const nested = depth > 1 && item !== null && typeof item === 'object' && !Array.isArray(item);
    return [key, nested ? omitLarge(item as JsonRecord, depth - 1) : orOmitted(item)];
  }));
}
