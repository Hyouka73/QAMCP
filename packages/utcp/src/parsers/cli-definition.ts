import { CONTRACT_SCHEMA_VERSION, normalizeContract, type CliArgToken, type CliContract } from '../contracts.js';
import { UtcpError } from '../errors.js';
import { assertKnownKeys, isRecord } from '../json.js';

import { qualifiedId, type DiscoveryOptions } from './discovery.js';

/** Elemento de la plantilla: cada uno produce elementos completos de argv, nunca fragmentos. */
export type CliArgTemplate =
  | string
  | { readonly param: string; readonly allowLeadingDash?: boolean }
  | { readonly param: string; readonly option: string; readonly style?: 'separate' | 'equals' }
  | { readonly param: string; readonly flag: string };

export interface CliDefinition {
  readonly name: string;
  readonly description?: string;
  readonly command: string;
  readonly args?: readonly CliArgTemplate[];
  readonly inputs?: unknown;
  readonly outputs?: unknown;
  readonly tags?: readonly string[];
}

export function parseCliDefinition(input: unknown, options: DiscoveryOptions = {}): CliContract {
  if (!isRecord(input)) throw new UtcpError('cli_definition_invalid', 'La definición CLI debe ser un objeto', '#');
  assertKnownKeys(input, ['name', 'description', 'command', 'args', 'inputs', 'outputs', 'tags'], 'cli_definition_invalid', '#');
  if (typeof input.name !== 'string') throw new UtcpError('cli_definition_invalid', 'name es obligatorio', '#/name');
  if (typeof input.command !== 'string' || input.command.length === 0) {
    throw new UtcpError('cli_definition_invalid', 'command es obligatorio', '#/command');
  }
  const contract = normalizeContract({
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    kind: 'cli',
    contractId: qualifiedId(input.name, options),
    description: input.description ?? '',
    inputs: input.inputs ?? { type: 'object', properties: {}, additionalProperties: false },
    outputs: input.outputs ?? null,
    tags: input.tags ?? [],
    origin: { type: 'cli_definition', locator: input.name },
    invocation: { command: input.command, args: parseCliArgs(input.args ?? [], '#/args') },
  });
  if (contract.kind !== 'cli') throw new UtcpError('cli_definition_invalid', 'Contrato CLI inesperado', '#');
  return contract;
}

export function parseCliArgs(input: unknown, location: string): CliArgToken[] {
  if (!Array.isArray(input)) throw new UtcpError('cli_definition_invalid', 'args debe ser una lista', location);
  return input.map((raw: unknown, i): CliArgToken => {
    const at = `${location}/${i}`;
    const fail = (message: string): UtcpError => new UtcpError('cli_definition_invalid', message, at);
    if (typeof raw === 'string') return { type: 'literal', value: raw };
    if (!isRecord(raw) || typeof raw.param !== 'string') throw fail('Cada argumento es un literal o un objeto con param');
    const name = raw.param;
    if (raw.option !== undefined) {
      assertKnownKeys(raw, ['param', 'option', 'style'], 'cli_definition_invalid', at);
      const style = raw.style ?? 'separate';
      if (typeof raw.option !== 'string' || (style !== 'separate' && style !== 'equals')) throw fail('option o style inválido');
      return { type: 'option', option: raw.option, name, style };
    }
    if (raw.flag !== undefined) {
      assertKnownKeys(raw, ['param', 'flag'], 'cli_definition_invalid', at);
      if (typeof raw.flag !== 'string') throw fail('flag inválido');
      return { type: 'flag', flag: raw.flag, name };
    }
    assertKnownKeys(raw, ['param', 'allowLeadingDash'], 'cli_definition_invalid', at);
    const allowLeadingDash = raw.allowLeadingDash ?? false;
    if (typeof allowLeadingDash !== 'boolean') throw fail('allowLeadingDash debe ser booleano');
    return { type: 'param', name, allowLeadingDash };
  });
}
