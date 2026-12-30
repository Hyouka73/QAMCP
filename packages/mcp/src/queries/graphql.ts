import { Kind, OperationTypeNode, parse, visit, type DocumentNode, type SelectionSetNode, type ValueNode } from 'graphql';

import { choosesOperation, fieldProblem, groupsOperations, isReadOperation, isStatus, looksHarmful, textProblem, type FieldProblem, type TextProblem } from './names.js';

const MAX_TOKENS = 3000;
const MAX_FIELDS = 300;
export type GraphqlProblem = 'graphql_ilegible' | 'graphql_no_es_consulta' | FieldProblem | TextProblem;
export interface GraphqlRead {
  /** Todo lo que pide, con el nombre de sus argumentos: «clientes(estado).pagos.total». */
  readonly fields: readonly string[];
  readonly operations: readonly { readonly field: string; readonly value: string }[];
  readonly values: readonly (readonly [string, string])[];
  /** Los estados que pide, con su sitio completo. Con una variable, el valor viaja aparte. */
  readonly states: readonly { readonly field: string; readonly value: string; readonly variable: boolean }[];
}
class Unread extends Error { constructor(readonly problem: GraphqlProblem) { super(problem); } }
const no = (problem: GraphqlProblem): never => { throw new Unread(problem); };

/**
 * Lee la petición con el analizador de referencia y mira todos los niveles: un `query` puede llamar, también dentro de
 * otro dato, a algo que cambia datos si el sistema lo programó así.
 */
export function readGraphql(source: string, operationName: string | undefined): GraphqlRead | { problem: GraphqlProblem } {
  let document: DocumentNode;
  try { document = parse(source, { maxTokens: MAX_TOKENS, noLocation: true }); } catch { return { problem: 'graphql_ilegible' }; }
  try { return read(document, operationName); } catch (error) { return { problem: error instanceof Unread ? error.problem : 'graphql_ilegible' }; }
}

function read(document: DocumentNode, operationName: string | undefined): GraphqlRead {
  const operations = document.definitions.filter(item => item.kind === Kind.OPERATION_DEFINITION);
  const fragments = document.definitions.filter(item => item.kind === Kind.FRAGMENT_DEFINITION);
  if (operations.length + fragments.length !== document.definitions.length) no('graphql_ilegible');
  if (operations.length !== 1) no('varias_operaciones');
  const [operation] = operations;
  if (operation.operation !== OperationTypeNode.QUERY) no('graphql_no_es_consulta');
  if (operationName !== undefined && operationName !== operation.name?.value) no('graphql_ilegible');
  if ([operation, ...fragments].some(item => item.name && looksHarmful(item.name.value))) no('parece_accion');

  const chosen: { field: string; value: string }[] = [];
  const values: [string, string][] = [];
  const named = (name: string) => { const problem = fieldProblem(name); if (problem) no(problem); };
  const states: { field: string; value: string; variable: boolean }[] = [];
  const value = (name: string, node: ValueNode, place: readonly string[] = [name]): void => {
    if (node.kind === Kind.LIST) { if (choosesOperation(name)) no('operacion_no_clara'); node.values.forEach(item => { value(name, item, place); }); return; }
    if (node.kind === Kind.OBJECT) {
      if (choosesOperation(name)) no('operacion_no_clara');
      node.fields.forEach(item => { named(item.name.value); value(item.name.value, item.value, [...place, item.name.value]); });
      return;
    }
    if (isStatus(place) && node.kind !== Kind.NULL) {
      const variable = node.kind === Kind.VARIABLE;
      states.push({ field: place.join('.'), value: variable ? node.name.value : String(node.value), variable });
    }
    const text = node.kind === Kind.STRING || node.kind === Kind.ENUM ? node.value : undefined;
    if (choosesOperation(name)) {
      // Con una variable no se ve aquí qué elige.
      if (text === undefined || !isReadOperation(text)) return no('operacion_no_clara');
      chosen.push({ field: name, value: text });
      return;
    }
    if (node.kind === Kind.INT || node.kind === Kind.FLOAT) values.push([name, node.value]);
    if (text === undefined) return;
    const problem = textProblem(text, [name]);
    if (problem) no(problem);
    values.push([name, text]);
  };

  const used = new Set<string>();
  const fields: string[] = [];
  let seen = 0;
  const walk = (set: SelectionSetNode, path: readonly string[], inside: readonly string[]): void => {
    for (const item of set.selections) {
      if (++seen > MAX_FIELDS) no('graphql_ilegible');
      if (item.kind === Kind.FIELD) {
        const name = item.name.value;
        if (name === '__typename' && path.length && !item.arguments?.length) continue;
        if (name.startsWith('__')) no('graphql_ilegible');
        if (groupsOperations(name)) no('varias_operaciones');
        if ((looksHarmful(name) && name !== 'hasNextPage') || (item.alias && looksHarmful(item.alias.value))) no('parece_accion');
        const given = item.arguments ?? [];
        given.forEach(argument => { named(argument.name.value); value(argument.name.value, argument.value); });
        const here = [...path, given.length ? `${name}(${given.map(argument => argument.name.value).join(', ')})` : name];
        if (item.selectionSet) walk(item.selectionSet, here, inside); else fields.push(here.join('.'));
        continue;
      }
      // Un fragmento en la raíz escondería datos principales.
      if (!path.length) no('graphql_ilegible');
      if (item.kind === Kind.INLINE_FRAGMENT) { walk(item.selectionSet, path, inside); continue; }
      const name = item.name.value;
      const fragment = fragments.filter(other => other.name.value === name);
      if (fragment.length !== 1 || inside.includes(name)) no('graphql_ilegible');
      used.add(name);
      walk(fragment[0].selectionSet, path, [...inside, name]);
    }
  };
  walk(operation.selectionSet, [], []);
  if (used.size !== fragments.length) no('graphql_ilegible');
  for (const { variable, defaultValue } of operation.variableDefinitions ?? []) {
    named(variable.name.value);
    // «$e: Int = 2» es el valor de lo que esa variable rellena.
    const filled = states.filter(item => item.variable && item.value === variable.name.value);
    if (defaultValue) (filled.length ? filled.map(item => item.field.split('.')) : [[variable.name.value]]).forEach(place => { value(variable.name.value, defaultValue, place); });
  }
  visit(document, {
    NamedType: node => { if (looksHarmful(node.name.value)) no('parece_accion'); },
    Directive: node => { if (!['include', 'skip'].includes(node.name.value)) no('graphql_ilegible'); },
  });
  return { fields: [...new Set(fields)], operations: chosen, values, states };
}
