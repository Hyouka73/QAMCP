import type { UtcpEngine, UtcpExecutionResult } from '../../src/index.js';

/** Registra un contrato HTTP a partir de un manual mínimo y devuelve su referencia de ejecución. */
export function registerHttp(
  engine: UtcpEngine,
  url: string,
  extra: Record<string, unknown> = {},
  tool: Record<string, unknown> = {},
): { contractId: string; expectedSha256: string } {
  const { contracts, rejected } = engine.discover({
    type: 'utcp_manual',
    document: { tools: [{ name: 'tool', ...tool, tool_call_template: { call_template_type: 'http', url, ...extra } }] },
  });
  if (rejected[0]) throw rejected[0].error;
  const record = engine.register(contracts[0]);
  return { contractId: record.contractId, expectedSha256: record.sha256 };
}

export function httpEvidence(result: UtcpExecutionResult) {
  if (result.evidence?.kind !== 'http') throw new Error(`Sin evidencia HTTP: ${result.status}/${result.code} ${result.message}`);
  return result.evidence;
}

export function cliEvidence(result: UtcpExecutionResult) {
  if (result.evidence?.kind !== 'cli') throw new Error(`Sin evidencia CLI: ${result.status}/${result.code} ${result.message}`);
  return result.evidence;
}

/** Captura el error tipado de una función síncrona. */
export function errorOf(run: () => unknown): { code: unknown; location: unknown } {
  try {
    run();
  } catch (error) {
    const typed = error as { code?: unknown; location?: unknown };
    return { code: typed.code, location: typed.location };
  }
  throw new Error('Se esperaba un error');
}
