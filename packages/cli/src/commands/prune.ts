import { join } from 'node:path';

import { callModuleTool, hasQaDirectory } from '../lib/module-tool.js';

export interface PruneCommandOptions {
  olderThanDays?: string | number;
  maxBytes?: string | number;
  maxEntries?: string | number;
  includeScreenshots?: boolean;
  includeHashes?: boolean;
  onlyDiscoveryImages?: boolean;
  dryRun?: boolean;
}

export interface PruneAuditResult {
  candidateRunsCount: number;
  candidateArtifactsCount: number;
  candidateBytes: number;
  candidateHashesCount?: number;
  candidateExecutionsCount?: number;
  markedHistoryEntriesCount?: number;
  isDryRun: boolean;
  quotaSatisfied?: boolean;
  remainingRuntimeBytes?: number;
}

/** Los recuentos de `qap_prune`: con `dryRun`, lo que se podaría; sin él, lo podado. */
type PrunePayload = Required<Omit<PruneAuditResult, 'isDryRun' | 'quotaSatisfied' | 'remainingRuntimeBytes'>>
  & Pick<PruneAuditResult, 'quotaSatisfied' | 'remainingRuntimeBytes'>;

function numericOption(value: string | number | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && value.trim() === '') throw new Error(`${name} requires a number`);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error(`${name} requires a non-negative safe integer`);
  return number;
}

/**
 * Subcomando `qap prune` (S75-017).
 */
export async function handlePrune(options: PruneCommandOptions = {}): Promise<PruneAuditResult> {
  const olderThanDays = numericOption(options.olderThanDays, '--older-than-days');
  const maxEntries = numericOption(options.maxEntries, '--max-entries') ?? 0; // 0: sin límite por cantidad
  const maxBytes = numericOption(options.maxBytes, '--max-bytes');
  const isDryRun = Boolean(options.dryRun);

  if (!hasQaDirectory()) {
    process.stdout.write(`El directorio runtime no existe en ${join(process.cwd(), '.qa', 'runtime')}. No hay nada para podar.\n`);
    return {
      candidateRunsCount: 0,
      candidateArtifactsCount: 0,
      candidateBytes: 0,
      candidateHashesCount: 0,
      candidateExecutionsCount: 0,
      markedHistoryEntriesCount: 0,
      isDryRun,
    };
  }

  if (options.onlyDiscoveryImages) {
    const { discoveryImagesCount, bytesFreed } = await callModuleTool('qap_prune', { dryRun: isDryRun, onlyDiscoveryImages: true }) as unknown as { discoveryImagesCount: number; bytesFreed: number };
    process.stdout.write(`${isDryRun ? '[DRY RUN] Imágenes de la exploración que se eliminarían' : '✔ Imágenes de la exploración eliminadas'}: ${discoveryImagesCount} (${bytesFreed} bytes). Los textos y documentos se conservan.\n`);
    return { candidateRunsCount: 0, candidateArtifactsCount: discoveryImagesCount, candidateBytes: bytesFreed, isDryRun };
  }

  const {
    candidateRunsCount, candidateArtifactsCount, candidateBytes, candidateHashesCount, candidateExecutionsCount,
    markedHistoryEntriesCount, quotaSatisfied, remainingRuntimeBytes,
  } = await callModuleTool('qap_prune', {
    dryRun: isDryRun,
    maxEntries,
    includeScreenshots: Boolean(options.includeScreenshots),
    includeHashes: Boolean(options.includeHashes),
    includeExecutions: true,
    // Omitir la antigüedad no es pedir 30 días: vale 30 para las corridas y ninguna para las ejecuciones.
    ...(olderThanDays === undefined ? {} : { olderThanDays }),
    ...(maxBytes === undefined ? {} : { maxBytes }),
  }) as unknown as PrunePayload;

  if (quotaSatisfied === false) {
    process.stdout.write('Cuota no alcanzable sin eliminar registros o contenido protegido; se conserva.\n');
  }

  if (isDryRun) {
    process.stdout.write(
      `[DRY RUN] Espacio liberable estimado: ${candidateBytes} bytes (${candidateRunsCount} corrida(s) candidata(s), ${candidateArtifactsCount} artefacto(s) multimedia, ${candidateHashesCount} hash(es)). Ningún archivo fue eliminado.\n`
    );
  } else {
    process.stdout.write(
      `✔ Poda completada: ${candidateBytes} bytes liberados. ${candidateRunsCount} corrida(s) eliminada(s), ${candidateArtifactsCount} artefacto(s) multimedia purgados.\n`
    );
  }

  if (candidateExecutionsCount > 0 || markedHistoryEntriesCount > 0) {
    process.stdout.write(
      `Ejecuciones en .qa/executions: ${candidateExecutionsCount}. Entradas de historial marcadas con execution_exists: false: ${markedHistoryEntriesCount}.\n`
    );
  }

  return {
    candidateRunsCount,
    candidateArtifactsCount,
    candidateBytes,
    candidateHashesCount,
    candidateExecutionsCount,
    markedHistoryEntriesCount,
    isDryRun,
    ...(maxBytes === undefined ? {} : { quotaSatisfied, remainingRuntimeBytes }),
  };
}
