import { createHash } from 'node:crypto';

// Solo tipos: el validador se ejecuta únicamente en el proceso hijo.
import type {
  AssertionResult,
  CsvOptions,
  DocumentCode,
  DocumentLimits,
  DocumentVerdict,
  PdfAssertion,
  QapVerdictMapping,
  SpreadsheetAssertion,
  VerdictCounts,
} from '@qap/document-validator';

import { checkEvidence, type CheckedEvidence } from './document-evidence.js';
import {
  DocumentIsolation,
  invalidOutput,
  resolveIsolationLimits,
  type DocumentIsolationLimits,
  type IsolationFailureCode,
} from './document-isolation.js';
import { copyPlainJson } from './document-request.js';
import { reject, succeed, unavailable, type CapabilityState, type PortResult } from './result.js';
import { confineExistingPath, isAbsoluteRoot, readConfinedFile, type ConfinedReadCode } from './workspace-confinement.js';

/** Fallos del puerto. Con cualquiera de ellos no hay veredicto. */
export type DocumentValidationFailureCode = ConfinedReadCode | IsolationFailureCode | 'document_request_invalid';

/** El valor por defecto de `maxFileBytes` en el validador, que aquí no se puede importar. */
const DEFAULT_MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Política del host: ni los límites ni la confianza en fórmulas se aceptan en la solicitud. */
export interface DocumentValidationHostConfig {
  readonly limits?: Partial<DocumentLimits>;
  /** Acepta valores en caché que el libro pide recalcular. Por defecto son INDETERMINATE. */
  readonly trustStaleFormulaCache?: boolean;
  /** Topes del proceso que evalúa cada documento. Los omitidos valen `DEFAULT_ISOLATION_LIMITS`. */
  readonly isolation?: Partial<DocumentIsolationLimits>;
}

/** `path` es relativa a la raíz del workspace, o absoluta dentro de ella. */
export type DocumentValidationInput =
  | { readonly path: string; readonly kind: 'pdf'; readonly assertions: readonly PdfAssertion[] }
  | { readonly path: string; readonly kind: 'xlsx'; readonly assertions: readonly SpreadsheetAssertion[] }
  | { readonly path: string; readonly kind: 'csv'; readonly assertions: readonly SpreadsheetAssertion[]; readonly csv?: CsvOptions };

export interface DocumentAssertionOutcome extends AssertionResult {
  readonly qap: QapVerdictMapping;
}

export interface UnresolvedAssertion {
  readonly id: string;
  readonly verdict: 'INDETERMINATE' | 'ERROR';
  readonly code: DocumentCode | null;
  readonly reason: string | null;
}

export interface DocumentValidation {
  readonly workspacePath: string;
  /** Veredicto nativo. Úsese este para agregar: `qap.step` no puede expresar "indeterminado". */
  readonly verdict: DocumentVerdict;
  readonly code: DocumentCode | null;
  readonly reason: string | null;
  readonly counts: VerdictCounts;
  readonly qap: QapVerdictMapping;
  readonly assertions: readonly DocumentAssertionOutcome[];
  /** Lo no decidido, visible aunque el agregado sea FAIL. */
  readonly unresolved: readonly UnresolvedAssertion[];
  /** JSON canónico de la evidencia: misma entrada, mismos bytes. */
  readonly evidence: { readonly json: string; readonly sha256: string };
}

export interface DocumentValidationPort {
  /**
   * Evalúa el documento en un proceso hijo con topes duros de tiempo y de heap: un documento hostil no
   * bloquea ni tumba este proceso. Aquí solo se confina la ruta y se leen los bytes.
   *
   * Un documento que el validador no puede leer es una validación con veredicto `ERROR`. Si no llega a haber
   * veredicto (ruta o archivo inadmisibles, plazo, caída, cola llena, sin aislamiento), es un fallo del puerto.
   * La promesa no se rechaza, sea cual sea la entrada.
   *
   * La solicitud debe ser JSON puro: con `undefined` en cualquier propiedad, `NaN`, fechas, `RegExp`, listas con
   * huecos, `Proxy` o propiedades simbólicas, calculadas o no enumerables es `document_request_invalid`. También
   * con una clave de primer nivel desconocida (`csv` lo es si `kind` no es `'csv'`), o con más de 50 000 valores,
   * 4 Mi de caracteres o 32 niveles. Una propiedad opcional que no se use se omite. `limits` y `xlsx` se ignoran:
   * los decide el host.
   *
   * Límites conocidos:
   * - La respuesta cabe en `isolation.maxOutputBytes` (8 MiB por defecto) o es un fallo, aunque sea legítima.
   * - La memoria del hijo fuera del heap de V8 solo la acota el plazo. Un hijo de prueba que reserva búferes
   *   llegó a 3 GB; el documento más exigente medido, a 680 MB de RSS. Por defecto puede haber dos hijos a la vez.
   * - El plazo cuenta desde que se lanza el hijo; no incluye la espera en la cola ni la lectura del archivo.
   * - Un enlace duro del workspace a un archivo ajeno se lee, y otro proceso que pueda escribir en el workspace
   *   y actúe con precisión de milisegundos puede burlar el confinamiento: ver `readConfinedFile`.
   */
  validate(input: DocumentValidationInput): Promise<PortResult<DocumentValidation, DocumentValidationFailureCode>>;
  /** Mata las evaluaciones en curso y espera a que terminen. Las llamadas posteriores se rechazan. */
  close(): Promise<void>;
}

interface DocumentRuntime {
  readonly root: string;
  readonly limits: Partial<DocumentLimits>;
  readonly trustStaleFormulaCache: boolean;
  readonly isolation: DocumentIsolation;
}

export function createDocumentValidationPort(
  config: DocumentValidationHostConfig | undefined,
  workspaceRoot: string | undefined,
  childEntry?: string,
): { port: DocumentValidationPort; state: CapabilityState<unknown> } {
  const state = compose(config, workspaceRoot, childEntry);
  return {
    state,
    port: {
      validate: async (input) => (state.ok ? validate(state.value, input) : state),
      close: async () => (state.ok ? state.value.isolation.close() : undefined),
    },
  };
}

function compose(
  config: DocumentValidationHostConfig | undefined,
  workspaceRoot: string | undefined,
  childEntry: string | undefined,
): CapabilityState<DocumentRuntime> {
  if (config === undefined) return unavailable('document_validation', 'not_configured', 'El host no ha configurado la validación de documentos.');
  if (!isAbsoluteRoot(workspaceRoot)) {
    return unavailable('document_validation', 'invalid_configuration', 'La validación de documentos exige una raíz de workspace absoluta.');
  }
  const isolation = resolveIsolationLimits(config.isolation);
  if (isolation === null || !Object.values(config.limits ?? {}).every((limit) => limit === undefined || typeof limit === 'number')) {
    return unavailable('document_validation', 'invalid_configuration', 'Los límites de documentos o los topes de aislamiento no son válidos.');
  }
  return succeed({
    root: workspaceRoot,
    limits: { ...config.limits },
    trustStaleFormulaCache: config.trustStaleFormulaCache === true,
    isolation: new DocumentIsolation(isolation, childEntry),
  });
}

/** Claves que puede llevar una solicitud, además de `csv` si es de ese tipo. */
const REQUEST_KEYS = ['path', 'kind', 'assertions'];
/** Política del host: se admiten para no romper a quien las envía, pero no tienen ningún efecto. */
const IGNORED_KEYS = ['limits', 'xlsx'];

/**
 * Copia la solicitud antes de la primera espera: el llamador no puede cambiarla después. `null` si no es JSON
 * puro o lleva una clave que no existe.
 */
function readRequest(input: unknown): Record<string, unknown> | null {
  const request = copyPlainJson(input);
  if (request === null) return null;
  const known = [...REQUEST_KEYS, ...IGNORED_KEYS, ...(request.kind === 'csv' ? ['csv'] : [])];
  return Object.keys(request).every((key) => known.includes(key)) ? request : null;
}

async function validate(
  runtime: DocumentRuntime,
  input: unknown,
): Promise<PortResult<DocumentValidation, DocumentValidationFailureCode>> {
  const snapshot = readRequest(input);
  if (snapshot === null) return reject('document_request_invalid', 'La solicitud debe ser JSON puro, de tamaño razonable y sin claves desconocidas.');
  const confined = await confineExistingPath(runtime.root, snapshot.path);
  if (!confined.ok) return confined;
  const { realPath, workspacePath } = confined.value;
  const request = Buffer.from(JSON.stringify({
    ...snapshot,
    name: workspacePath,
    // Siempre los del host: pisan los que vengan en la solicitud.
    limits: runtime.limits,
    xlsx: { trustStaleFormulaCache: runtime.trustStaleFormulaCache },
  }));

  let sizeBytes = 0;
  const output = await runtime.isolation.evaluate(async () => {
    const document = await readConfinedFile(runtime.root, realPath, maxFileBytes(runtime.limits));
    if (!document.ok) return document;
    sizeBytes = document.value.length;
    return succeed({ request, document: document.value });
  });
  if (!output.ok) return output;
  const checked = checkEvidence(output.value, {
    name: workspacePath, sizeBytes, assertions: Array.isArray(snapshot.assertions) ? snapshot.assertions.length : 0,
  });
  return checked === null ? invalidOutput('malformed') : succeed(toValidation(workspacePath, checked));
}

/** Un límite mal configurado no se corrige aquí: el validador lo rechaza con `OPTIONS_INVALID`. */
function maxFileBytes({ maxFileBytes: configured = DEFAULT_MAX_FILE_BYTES }: Partial<DocumentLimits>): number {
  return Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_MAX_FILE_BYTES;
}

function toValidation(workspacePath: string, { json, evidence, verdict, assertionVerdicts }: CheckedEvidence): DocumentValidation {
  return {
    workspacePath,
    verdict: evidence.verdict,
    code: evidence.code,
    reason: evidence.reason,
    counts: evidence.counts,
    qap: verdict,
    assertions: evidence.assertions.map((assertion, index) => ({ ...assertion, qap: assertionVerdicts[index] })),
    unresolved: evidence.assertions.flatMap(({ id, verdict: own, code, reason }) =>
      (own === 'INDETERMINATE' || own === 'ERROR' ? [{ id, verdict: own, code, reason }] : [])),
    evidence: { json, sha256: createHash('sha256').update(json).digest('hex') },
  };
}
