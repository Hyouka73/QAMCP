import { Kind, OperationTypeNode, parse, visit, type DocumentNode, type ValueNode } from 'graphql';

import { choosesOperation, groupsOperations, isReadOperation, looksHarmful } from './names.js';

const MAX_TOKENS = 3000;
export type GraphqlProblem = 'graphql_ilegible' | 'graphql_no_es_consulta' | 'varias_operaciones' | 'parece_accion';

/**
 * Lee la petición con el analizador de referencia y mira cada dato principal que pide. Un `query` puede llamar a algo
 * que cambia datos si el sistema lo programó así, por eso su nombre también cuenta.
 */
export function readGraphql(source: string, operationName: string | undefined): { fields: string[] } | { problem: GraphqlProblem } {
  let document: DocumentNode;
  try { document = parse(source, { maxTokens: MAX_TOKENS, noLocation: true }); } catch { return { problem: 'graphql_ilegible' }; }
  const operations = document.definitions.filter(item => item.kind === Kind.OPERATION_DEFINITION);
  if (document.definitions.some(item => item.kind !== Kind.OPERATION_DEFINITION && item.kind !== Kind.FRAGMENT_DEFINITION)) return { problem: 'graphql_ilegible' };
  if (operations.length !== 1) return { problem: 'varias_operaciones' };
  const [operation] = operations;
  if (operation.operation !== OperationTypeNode.QUERY) return { problem: 'graphql_no_es_consulta' };
  if (operationName !== undefined && operationName !== operation.name?.value) return { problem: 'graphql_ilegible' };
  if (operation.name && looksHarmful(operation.name.value)) return { problem: 'parece_accion' };
  const fields: string[] = [];
  for (const item of operation.selectionSet.selections) {
    // Un fragmento en la raíz escondería datos principales.
    if (item.kind !== Kind.FIELD) return { problem: 'graphql_ilegible' };
    const name = item.name.value;
    if (name.startsWith('__') || groupsOperations(name)) return { problem: name.startsWith('__') ? 'graphql_ilegible' : 'varias_operaciones' };
    if ([name, item.alias?.value ?? ''].some(looksHarmful)) return { problem: 'parece_accion' };
    fields.push(name);
  }
  let problem: GraphqlProblem | undefined;
  const text = (name: string, value: string) => {
    if (choosesOperation(name) ? !isReadOperation(value) : /^[\w.-]+$/.test(value) && looksHarmful(value)) problem = 'parece_accion';
  };
  const check = (node: { name: { value: string }; value: ValueNode }) => {
    if (groupsOperations(node.name.value)) problem = 'varias_operaciones';
    else if (looksHarmful(node.name.value)) problem = 'parece_accion';
    else if (node.value.kind === Kind.STRING || node.value.kind === Kind.ENUM) text(node.name.value, node.value.value);
    // Con una variable, su valor llega aparte y se revisa con los demás campos.
    else if (choosesOperation(node.name.value) && node.value.kind !== Kind.VARIABLE) problem = 'parece_accion';
  };
  visit(document, {
    Argument: check,
    ObjectField: check,
    Directive: node => { if (!['include', 'skip'].includes(node.name.value)) problem = 'graphql_ilegible'; },
  });
  return problem ? { problem } : { fields };
}
