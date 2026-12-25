import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { createAdbExecutor, type AdbExecutor } from '@qap/mobile';

import { normalizePathKey } from './application/safe-storage.js';
import { McpToolError } from './dispatcher.js';
import {
  createCapabilityPorts,
  DEFAULT_ISOLATION_LIMITS,
  type CapabilityName,
  type CapabilityPorts,
  type CapabilityPortsDependencies,
  type CapabilityUnavailable,
  type DocumentValidationHostConfig,
  type MobileHostConfig,
  type UtcpHostConfig,
} from './ports/index.js';
import { confineExistingPath } from './ports/workspace-confinement.js';

export type CapabilitySection<T> = T | 'invalid';

/** `http` y `cli` del puerto, más las restricciones propias de la herramienta. */
export interface UtcpToolConfig {
  readonly port: UtcpHostConfig;
  /** Raíces canónicas de los workspaces que pueden usar la sección. */
  readonly projectRoots: readonly string[];
  readonly allowedOrigins: readonly string[];
  readonly allowedMethods: readonly string[];
  /** Por comando: opciones que un contrato puede usar después de `argsPrefix`. */
  readonly allowedCliOptions: Readonly<Record<string, readonly string[]>>;
  readonly exposeOutput: boolean;
}

export interface MobileToolConfig {
  readonly port: MobileHostConfig;
  readonly projectRoots: readonly string[];
  readonly allowedDevices: readonly string[];
}

/** Política del operador. Una sección ausente queda sin configurar; `documentValidation` ausente usa los topes por defecto. */
export interface HostCapabilities {
  readonly utcp?: CapabilitySection<UtcpToolConfig>;
  readonly mobile?: CapabilitySection<MobileToolConfig>;
  readonly documentValidation?: CapabilitySection<DocumentValidationHostConfig>;
}

export interface CapabilityOptions {
  readonly config?: HostCapabilities;
  readonly dependencies?: CapabilityPortsDependencies;
  /** Plazo real de `replay_plan`. Por defecto 300 000; solo se cambia en pruebas. */
  readonly replayDeadlineMs?: number;
  /** Cuota de `artifact_directory`. Por defecto 1000 archivos y 1 GiB; solo se cambia en pruebas. */
  readonly captureQuota?: { readonly maxFiles: number; readonly maxBytes: number };
}

export type UtcpToolPolicy = Omit<UtcpToolConfig, 'projectRoots'>;
export type MobileToolPolicy = Pick<MobileToolConfig, 'allowedDevices'>;

const DEFAULT_ARTIFACT_DIRECTORY = '.qa/evidence/mobile';
const DEFAULT_REPLAY_DEADLINE_MS = 300_000;
const DEFAULT_CAPTURE_QUOTA = { maxFiles: 1_000, maxBytes: 1024 * 1024 * 1024 };
/** Salida máxima de adb: lo más que puede ocupar una captura todavía sin escribir. */
const CAPTURE_RESERVED_BYTES = 64 * 1024 * 1024;
const MAX_ACTIVE_CALLS = 8;
const MAX_REGISTRATIONS = 500;
const MAX_DOCUMENTS = 2;
const MAX_WAITING_DOCUMENTS = 8;

/** Señal de la llamada que está usando adb: el puerto móvil no la recibe. */
const callSignal = new AsyncLocalStorage<AbortSignal>();

/** Tras abortar no se lanza más adb. La orden en curso no se corta: soltar el dispositivo antes permitiría dos a la vez. */
const cancellable = (inner: AdbExecutor): AdbExecutor => ({
  run: (args, options) => (callSignal.getStore()?.aborted
    ? Promise.resolve({ kind: 'failed', reason: 'killed' })
    : inner.run(args, options)),
});

interface WorkspaceState {
  readonly ports: CapabilityPorts;
  readonly controller: AbortController;
  readonly active: { utcp: number; mobile: number };
  registrations: number;
  captures: number;
  /** Las reservas de captura se atienden de una en una. */
  captureTurn: Promise<unknown>;
}

interface DocumentWaiter {
  grant(): void;
  cancel(): void;
}

/** Puertos y límites de las tres capacidades, separados por workspace. Lo crea el servidor y lo cierra con él. */
export class CapabilityRuntime {
  /** `null` si la sección falta o es `'invalid'`. */
  readonly utcpPolicy: UtcpToolPolicy | null;
  readonly mobilePolicy: MobileToolPolicy | null;
  /** Rutas de la configuración que no deben aparecer en las respuestas. */
  readonly hostPaths: readonly string[];
  readonly replayDeadlineMs: number;

  private readonly config: HostCapabilities;
  private readonly dependencies: CapabilityPortsDependencies;
  private readonly captureQuota: { readonly maxFiles: number; readonly maxBytes: number };
  private readonly artifactDirectory: string;
  private readonly workspaces = new Map<string, WorkspaceState>();
  /** Cierres de workspaces ya retirados que `close` todavía debe esperar. */
  private readonly forgotten = new Set<Promise<void>>();
  private documents = 0;
  private readonly waitingDocuments: DocumentWaiter[] = [];
  private closing: Promise<void> | undefined;

  constructor(options: CapabilityOptions = {}) {
    const { config = {}, dependencies = {} } = options;
    this.config = { ...config, documentValidation: withinDocumentCaps(config.documentValidation) };
    const utcp = configured(config.utcp);
    const mobile = configured(config.mobile);
    this.utcpPolicy = utcp ?? null;
    this.mobilePolicy = mobile ?? null;
    this.artifactDirectory = mobile?.port.artifactDirectory ?? DEFAULT_ARTIFACT_DIRECTORY;
    this.hostPaths = [
      ...(mobile ? [mobile.port.adbPath] : []),
      ...(utcp?.port.cli ? [utcp.port.cli.cwd, ...Object.values(utcp.port.cli.commands).map(({ executable }) => executable)] : []),
    ];
    this.replayDeadlineMs = options.replayDeadlineMs ?? DEFAULT_REPLAY_DEADLINE_MS;
    this.captureQuota = options.captureQuota ?? DEFAULT_CAPTURE_QUOTA;

    const { adbExecutor: injected, ...others } = dependencies;
    const created = injected || !mobile ? null : createAdbExecutor({ adbPath: mobile.port.adbPath });
    // Si no se puede crear, el puerto lo intenta igual y lo declara como configuración inválida.
    const executor = injected ?? (created?.ok ? created.value : undefined);
    this.dependencies = { ...others, ...(executor ? { adbExecutor: cancellable(executor) } : {}) };
  }

  /** Puertos del workspace canónico; se componen en el primer uso. */
  ports(root: string): CapabilityPorts {
    return this.state(root).ports;
  }

  availability(root: string, capability: CapabilityName): 'available' | CapabilityUnavailable['reason'] {
    const section = { utcp: this.config.utcp, mobile_automation: this.config.mobile, document_validation: this.config.documentValidation }[capability];
    if (section === 'invalid') return 'invalid_configuration';
    const availability = this.ports(root).availability[capability];
    return availability.available ? 'available' : availability.failure.reason;
  }

  /** Une la señal de la llamada con la del workspace, que se aborta en `forget` y `close`. */
  signalFor(root: string, call: AbortSignal): AbortSignal {
    return AbortSignal.any([call, this.state(root).controller.signal]);
  }

  /** `null` si ya hay 8 llamadas de esa capacidad en curso en ese workspace. */
  enter(root: string, capability: 'utcp' | 'mobile'): (() => void) | null {
    const { active } = this.state(root);
    if (active[capability] >= MAX_ACTIVE_CALLS) return null;
    active[capability] += 1;
    return once(() => { active[capability] -= 1; });
  }

  /** Turno global de documentos: 2 en curso y 8 en espera entre todos los workspaces. */
  async enterDocuments(signal: AbortSignal): Promise<(() => void) | 'queue_full' | 'cancelled'> {
    if (this.closing || signal.aborted) return 'cancelled';
    if (this.documents < MAX_DOCUMENTS) {
      this.documents += 1;
      return this.documentTurn();
    }
    if (this.waitingDocuments.length >= MAX_WAITING_DOCUMENTS) return 'queue_full';
    return new Promise((resolve) => {
      const cancel = (): void => {
        const index = this.waitingDocuments.indexOf(waiter);
        if (index >= 0) this.waitingDocuments.splice(index, 1);
        resolve('cancelled');
      };
      const waiter: DocumentWaiter = {
        grant: () => {
          signal.removeEventListener('abort', cancel);
          resolve(this.documentTurn());
        },
        cancel,
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.waitingDocuments.push(waiter);
    });
  }

  /** Reserva sitio para una captura; `null` si se alcanzó la cuota. */
  async reserveCapture(root: string): Promise<(() => void) | null> {
    const state = this.state(root);
    const attempt = state.captureTurn.then(async () => {
      const used = await directoryUsage(root, this.artifactDirectory);
      const reserved = state.captures + 1;
      const { maxFiles, maxBytes } = this.captureQuota;
      if (used.files + reserved > maxFiles || used.bytes + reserved * CAPTURE_RESERVED_BYTES > maxBytes) return null;
      state.captures = reserved;
      return once(() => { state.captures -= 1; });
    });
    state.captureTurn = attempt.catch(() => undefined);
    return attempt;
  }

  /** `false` al agotar las 500 altas de contrato del workspace. */
  countRegistration(root: string): boolean {
    const state = this.state(root);
    if (state.registrations >= MAX_REGISTRATIONS) return false;
    state.registrations += 1;
    return true;
  }

  /** Ejecuta `task` de modo que, tras abortar `signal`, adb no se vuelva a lanzar. */
  withCancellation<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    return callSignal.run(signal, task);
  }

  /** Cancela lo que tenga en curso el workspace y olvida su estado, incluidos los contratos. */
  forget(root: string): void {
    const key = normalizePathKey(root);
    const state = this.workspaces.get(key);
    if (!state) return;
    this.workspaces.delete(key);
    state.controller.abort();
    const closed = state.ports.documentValidation.close();
    this.forgotten.add(closed);
    void closed.finally(() => this.forgotten.delete(closed));
  }

  /** Idempotente. Corta las peticiones y mata los procesos hijos de todos los workspaces. */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    const roots = [...this.workspaces.keys()];
    for (const root of roots) this.forget(root);
    for (const waiter of [...this.waitingDocuments]) waiter.cancel();
    this.closing = Promise.allSettled([...this.forgotten]).then(() => undefined);
    return this.closing;
  }

  private state(root: string): WorkspaceState {
    if (this.closing) throw new McpToolError('cancelled');
    const key = normalizePathKey(root);
    let state = this.workspaces.get(key);
    if (!state) {
      state = {
        ports: this.compose(root, key), controller: new AbortController(), active: { utcp: 0, mobile: 0 },
        registrations: 0, captures: 0, captureTurn: Promise.resolve(),
      };
      this.workspaces.set(key, state);
    }
    return state;
  }

  private compose(root: string, key: string): CapabilityPorts {
    const inScope = ({ projectRoots }: { readonly projectRoots: readonly string[] }): boolean =>
      projectRoots.some((allowed) => normalizePathKey(allowed) === key);
    const utcp = configured(this.config.utcp);
    const mobile = configured(this.config.mobile);
    const documentValidation = this.config.documentValidation ?? {};
    return createCapabilityPorts({
      workspaceRoot: root,
      // El motor comprueba el origen de la URL ya expandida, justo antes de resolver y conectar.
      ...(utcp && inScope(utcp) ? { utcp: { ...utcp.port, http: { ...utcp.port.http, allowedOrigins: utcp.allowedOrigins } } } : {}),
      ...(mobile && inScope(mobile) ? { mobile: { adbPath: mobile.port.adbPath, artifactDirectory: this.artifactDirectory } } : {}),
      ...(documentValidation === 'invalid' ? {} : { documentValidation }),
    }, this.dependencies);
  }

  private documentTurn(): () => void {
    return once(() => {
      const next = this.waitingDocuments.shift();
      if (next) next.grant(); // El turno pasa directamente: `documents` no cambia.
      else this.documents -= 1;
    });
  }
}

function configured<T extends object>(section: CapabilitySection<T> | undefined): T | undefined {
  return section === 'invalid' ? undefined : section;
}

/** El puerto admite topes mayores; la herramienta no, vengan del archivo del host o de `createMcpServer`. */
function withinDocumentCaps(section: HostCapabilities['documentValidation']): HostCapabilities['documentValidation'] {
  const { timeoutMs = 0, maxHeapMb = 0 } = configured(section)?.isolation ?? {};
  return timeoutMs > DEFAULT_ISOLATION_LIMITS.timeoutMs || maxHeapMb > DEFAULT_ISOLATION_LIMITS.maxHeapMb ? 'invalid' : section;
}

function once(action: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    action();
  };
}

/** Archivos y bytes ya guardados. Lo que no se pueda resolver cuenta cero: el puerto lo rechaza después con su motivo. */
async function directoryUsage(root: string, directory: string): Promise<{ files: number; bytes: number }> {
  const usage = { files: 0, bytes: 0 };
  const confined = await confineExistingPath(root, directory);
  if (!confined.ok) return usage;
  const { realPath } = confined.value;
  const entries = await readdir(realPath, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    usage.files += 1;
    usage.bytes += await lstat(join(realPath, entry.name)).then((stat) => stat.size, () => 0);
  }
  return usage;
}
