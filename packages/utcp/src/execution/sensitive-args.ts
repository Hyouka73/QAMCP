import type { UtcpContract } from '../contracts.js';
import { isRecord } from '../json.js';
import { isCredentialName, type NameMatcher } from '../redaction.js';

export interface SensitiveArguments {
  /** Argumentos que se ocultan enteros en la evidencia. */
  readonly names: ReadonlySet<string>;
  /** Los que son credenciales para la petición: si viajan en una cabecera, se retira al cambiar de origen. */
  readonly credentials: ReadonlySet<string>;
  /** Valores escalares que no deben aparecer en ningún campo de la evidencia. */
  readonly values: readonly string[];
}

/**
 * Un argumento es sensible si lo marca el contrato (`format: password`), si su nombre o el nombre con
 * el que viaja lo delata (`token`, `--password`), o si el llamador lo indica en `sensitiveArgs`. Dentro
 * de un argumento compuesto se aplican los mismos criterios a cada campo.
 */
export function collectSensitiveArguments(
  contract: UtcpContract,
  args: Readonly<Record<string, unknown>>,
  requested: readonly string[],
  isSensitiveName: NameMatcher,
): SensitiveArguments {
  const aliases = wireAliases(contract);
  const marked = (matches: NameMatcher): Set<string> => new Set([...requested, ...aliases.filter(([, wire]) => matches(wire)).map(([name]) => name)]);
  const names = marked(isSensitiveName);
  const credentials = marked(isCredentialName);
  const properties = isRecord(contract.inputs.properties) ? contract.inputs.properties : {};
  const values: string[] = [];
  for (const [name, value] of Object.entries(args)) {
    if (isMarked(name, properties[name], isSensitiveName)) names.add(name);
    if (isMarked(name, properties[name], isCredentialName)) credentials.add(name);
    collect(properties[name], value, names.has(name), isSensitiveName, values);
  }
  return { names, credentials, values };
}

function wireAliases(contract: UtcpContract): (readonly [name: string, wire: string])[] {
  if (contract.kind === 'http') return contract.invocation.params.map((param) => [param.name, param.wireName] as const);
  return contract.invocation.args.flatMap((token) => (token.type === 'option' ? [[token.name, token.option] as const] : []));
}

function isMarked(name: string, schema: unknown, matches: NameMatcher): boolean {
  return matches(name) || (isRecord(schema) && schema.format === 'password');
}

function collect(schema: unknown, value: unknown, sensitive: boolean, matches: NameMatcher, out: string[]): void {
  if (Array.isArray(value)) {
    const items = isRecord(schema) ? schema.items : undefined;
    for (const item of value as unknown[]) collect(items, item, sensitive || isMarked('', items, matches), matches, out);
  } else if (isRecord(value)) {
    const fields = isRecord(schema) ? schema : {};
    const properties = isRecord(fields.properties) ? fields.properties : {};
    for (const [name, child] of Object.entries(value)) {
      const childSchema = Object.hasOwn(properties, name) ? properties[name] : fields.additionalProperties;
      collect(childSchema, child, sensitive || isMarked(name, childSchema, matches), matches, out);
    }
  } else if (sensitive && (typeof value === 'string' || typeof value === 'number')) out.push(String(value));
}
