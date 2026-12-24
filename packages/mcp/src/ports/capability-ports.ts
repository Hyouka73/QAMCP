import type { AdbExecutor } from '@qap/mobile';
import type { DnsResolver } from '@qap/utcp';

import {
  createDocumentValidationPort,
  type DocumentValidationHostConfig,
  type DocumentValidationPort,
} from './document-validation-port.js';
import { createMobileAutomationPort, type MobileAutomationPort, type MobileHostConfig } from './mobile-automation-port.js';
import type { CapabilityName, CapabilityState, CapabilityUnavailable } from './result.js';
import { createUtcpPort, type UtcpHostConfig, type UtcpPort } from './utcp-port.js';

/**
 * Política completa de las capacidades. Solo la aporta la composición del host, nunca argumentos de
 * herramienta ni contenido generado. Una sección ausente deja esa capacidad no disponible.
 */
export interface CapabilityPortsConfig {
  /** Raíz absoluta que confina documentos y artefactos. */
  readonly workspaceRoot?: string;
  readonly utcp?: UtcpHostConfig;
  readonly mobile?: MobileHostConfig;
  readonly documentValidation?: DocumentValidationHostConfig;
}

/** Bordes sustituibles por la composición (pruebas o runtimes propios). */
export interface CapabilityPortsDependencies {
  readonly adbExecutor?: AdbExecutor;
  readonly dnsResolver?: DnsResolver;
  /**
   * Ruta absoluta de la entrada compilada del proceso que evalúa documentos, si no está junto al módulo
   * (p. ej. en un empaquetado propio). Si no existe, la validación falla cerrada.
   */
  readonly documentEvaluatorEntry?: string;
}

export type CapabilityAvailability = { readonly available: true } | { readonly available: false; readonly failure: CapabilityUnavailable };

export interface CapabilityPorts {
  readonly utcp: UtcpPort;
  readonly mobile: MobileAutomationPort;
  readonly documentValidation: DocumentValidationPort;
  readonly availability: Readonly<Record<CapabilityName, CapabilityAvailability>>;
}

/** No lanza ni tiene efectos: no abre red, no ejecuta procesos y no toca disco. */
export function createCapabilityPorts(config: CapabilityPortsConfig = {}, dependencies: CapabilityPortsDependencies = {}): CapabilityPorts {
  const utcp = createUtcpPort(config.utcp, dependencies.dnsResolver);
  const mobile = createMobileAutomationPort(config.mobile, config.workspaceRoot, dependencies.adbExecutor);
  const documents = createDocumentValidationPort(config.documentValidation, config.workspaceRoot, dependencies.documentEvaluatorEntry);
  return {
    utcp: utcp.port,
    mobile: mobile.port,
    documentValidation: documents.port,
    availability: {
      utcp: describe(utcp.state),
      mobile_automation: describe(mobile.state),
      document_validation: describe(documents.state),
    },
  };
}

function describe(state: CapabilityState<unknown>): CapabilityAvailability {
  return state.ok ? { available: true } : { available: false, failure: state.failure };
}
