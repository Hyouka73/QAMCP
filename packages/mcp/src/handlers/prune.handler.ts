import { existsSync } from 'node:fs';

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { discoveryImages } from '../application/discovery-images.js';
import { resolveContainedPath } from '../application/safe-storage.js';

import { applyPrune, planPrune, type PruneOptions } from './prune-operations.js';
import { withAuthorizedRoot } from './root-operation.js';
import { isObject, result, type StateDependencies } from './state-services.js';

const FLAGS = ['dryRun', 'includeScreenshots', 'includeHashes', 'includeExecutions', 'onlyDiscoveryImages'] as const;
const LIMITS = ['maxEntries', 'maxBytes'] as const;
const KEYS: ReadonlySet<string> = new Set(['targetPath', 'olderThanDays', ...FLAGS, ...LIMITS]);

/** `null` si algo no es válido. Una clave desconocida también: ignorar un `dry_run` mal escrito borraría de verdad. */
function parseOptions(args: unknown): PruneOptions | null {
  if (!isObject(args) || Object.keys(args).some(key => !KEYS.has(key))) return null;
  if (args.targetPath !== undefined && typeof args.targetPath !== 'string') return null;
  if (FLAGS.some(key => args[key] !== undefined && typeof args[key] !== 'boolean')) return null;
  if (LIMITS.some(key => args[key] !== undefined && !(Number.isSafeInteger(args[key]) && Number(args[key]) >= 0))) return null;
  const { olderThanDays: days } = args;
  // Algunos clientes ya lo envían como texto.
  if (days !== undefined && typeof days !== 'number' && !(typeof days === 'string' && /^\d+(\.\d+)?$/.test(days))) return null;
  if (days !== undefined && !(Number.isFinite(Number(days)) && Number(days) >= 0)) return null;
  return {
    olderThanDays: days === undefined ? undefined : Number(days),
    maxEntries: args.maxEntries as number | undefined,
    maxBytes: args.maxBytes as number | undefined,
    dryRun: args.dryRun === true,
    includeScreenshots: args.includeScreenshots === true,
    includeHashes: args.includeHashes === true,
    includeExecutions: args.includeExecutions === true,
  };
}

const totalBytes = (files: ReadonlyArray<{ readonly bytes: number }>): number => files.reduce((total, { bytes }) => total + bytes, 0);

/** `qap_prune`. Planifica todo antes de borrar nada; exige una concesión vigente también para auditar. */
export async function executePrune(rawArgs: unknown, rootDir: string, dependencies: StateDependencies): Promise<CallToolResult> {
  const options = parseOptions(rawArgs ?? {});
  if (!options) return result({ status: 'error', code: 'invalid_arguments', message: 'Argumentos inválidos para qap_prune.' }, true);
  return withAuthorizedRoot(dependencies, rootDir, 'prune_failed', async ({ root }) => {
    const { dryRun } = options;
    if ((rawArgs as { onlyDiscoveryImages?: boolean }).onlyDiscoveryImages) {
      const images = discoveryImages(root);
      if (!dryRun) images.remove();
      return { status: 'success', directorio_objetivo: rootDir, dryRun, ...(dryRun ? { read_only: true } : {}), discoveryImagesCount: images.count, bytesFreed: images.bytes,
        message: 'Solo las imágenes de la exploración. Los textos y los documentos se conservan, y sus enlaces a esas imágenes dejan de abrir.' };
    }
    if (!options.includeExecutions && !options.includeHashes && !existsSync(resolveContainedPath(root, '.qa/runtime'))) {
      return { status: 'success', directorio_objetivo: rootDir, message: 'No hay directorio runtime para podar.', freedBytes: 0 };
    }
    const plan = planPrune(root, options, Date.now());
    const { markedHistoryEntriesCount } = dryRun ? plan : await applyPrune(root, plan);
    const bytes = totalBytes(plan.runs) + totalBytes(plan.artifacts) + totalBytes(plan.executions) + totalBytes(plan.hashes);
    return {
      status: 'success', directorio_objetivo: rootDir, dryRun, ...(dryRun ? { read_only: true } : {}),
      deletedRunsCount: plan.runs.length, purgedArtifactsCount: plan.artifacts.length, bytesFreed: bytes,
      candidateRunsCount: plan.runs.length, candidateArtifactsCount: plan.artifacts.length, candidateBytes: bytes,
      candidateHashesCount: plan.hashes.length, candidateExecutionsCount: plan.executions.length, markedHistoryEntriesCount,
      ...plan.quota,
    };
  });
}
