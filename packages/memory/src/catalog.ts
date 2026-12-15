import { type Row, fields, need, str } from './core.js'

const text = { type: 'string' },
  object = { type: 'object' },
  strings = { type: 'array', items: text, minItems: 1 }
const choice = (...values: string[]) => ({ ...text, enum: values })
const record = (properties: Row, ...required: string[]) => ({
  ...object,
  properties,
  required,
  additionalProperties: false,
})
const axes = record({ rol: text, tenant: text, configuración: text })
const evidence = record({ path: text, sha256: { ...text, pattern: '^[a-fA-F0-9]{64}$' } }, 'path', 'sha256')
const item = (kind: string, props: Row, ...required: string[]) =>
  record({ kind: choice(kind), ...props }, 'kind', ...required)
const shapes: Row = {
  hints: {
    ...object,
    properties: {
      url: text,
      applicationId: text,
      repo_remote: text,
      name: text,
      openapi_title: text,
      system: text,
    },
  },
  environment: text,
  markers: { ...object, additionalProperties: text },
  budget_tokens: { type: 'integer', minimum: 1 },
  system: text,
  scope: object,
  entities: strings,
  kinds: strings,
  ids: { ...strings, maxItems: 20 },
  include_discarded: { type: 'boolean' },
  detail: { enum: ['resumen', 'procedencia', 'historial'], type: 'string' },
  create_system: record(
    {
      name: text,
      bindings: {
        type: 'array',
        minItems: 1,
        items: record(
          {
            type: choice('web_origin', 'android_app_id', 'repo_remote', 'openapi_title', 'alias'),
            value: text,
            prefix: text,
            environment: text,
          },
          'type',
          'value',
        ),
      },
    },
    'name',
    'bindings',
  ),
  items: {
    type: 'array',
    minItems: 1,
    maxItems: 50,
    items: {
      type: 'object',
      oneOf: [
        item(
          'entity',
          {
            key: text,
            type: choice('módulo', 'componente', 'ruta', 'pantalla', 'api', 'rol'),
            name: text,
            parent: text,
            aliases: strings,
          },
          'key',
          'type',
          'name',
        ),
        item(
          'claim',
          {
            entity: text,
            property: text,
            origin: choice(
              'observación',
              'texto_del_sistema',
              'documento',
              'expectativa',
              'inferencia',
              'estrategia',
            ),
            value: { anyOf: [text, { type: 'number' }, { type: 'boolean' }] },
            locator: text,
            body: { ...text, maxLength: 400 },
            scope: axes,
            depends_on: strings,
            evidence,
            efecto: text,
          },
          'entity',
          'property',
          'origin',
          'value',
          'locator',
        ),
        item(
          'confirm',
          {
            claim_ids: {
              ...strings,
              description:
                'Solo afirmaciones del plano observado. Para texto_del_sistema y documento envía claim.',
            },
            locator: text,
            evidence,
          },
          'claim_ids',
          'locator',
        ),
        item('contradicts', { claim_id: text, reason: text }, 'claim_id', 'reason'),
        item('preference', { text }, 'text'),
        item(
          'strategy_outcome',
          { claim_id: text, result: choice('funcionó', 'falló'), failure_class: text },
          'claim_id',
          'result',
        ),
      ],
    },
  },
  work_items: {
    type: 'array',
    minItems: 1,
    maxItems: 50,
    items: {
      ...record({
        id: text,
        rev: { type: 'integer', minimum: 1 },
        entity: text,
        type: choice('objetivo', 'pendiente', 'bloqueo', 'operación_incierta', 'decisión'),
        state: choice('abierta', 'en_curso', 'hecha', 'cancelada'),
        text,
        reconciliation: text,
      }),
      oneOf: [
        { required: ['id', 'rev'], not: { required: ['entity'] } },
        { required: ['type', 'text'], not: { required: ['id'] } },
      ],
    },
  },
  op: { type: 'string' },
  release: { type: 'boolean', description: 'Cede el arrendamiento con checkpoint.' },
  op_id: { type: 'string', description: 'UUID v4 privado, único por operación. Conserva para reintentos.' },
}
const envelope = 'system run_id lease_token op_id'
const definitions: Record<string, [string, string, string]> = {
  qap_open: [
    'Identifica sin crear. Lee restricciones, conflictos, trabajo y mapa.',
    'hints',
    'environment markers budget_tokens cursor',
  ],
  qap_recall: [
    'Consulta por entidades, tema o planos y propiedades.',
    'system environment',
    'entities query kinds scope budget_tokens cursor include_discarded',
  ],
  qap_get: ['Detalle como datos sin autoridad, hasta 20 identificadores.', 'system ids', 'detail'],
  qap_doc: ['Ficha. Usa kind ficha y scope como clave de entidad.', 'system environment scope kind', ''],
  qap_work: [
    'start con goal y system o create_system. resume con system y run_id. checkpoint o finish con summary y token.',
    'op op_id',
    'system environment run_id lease_token create_system goal markers summary next work_items harness model release',
  ],
  qap_remember: [
    'Registra un lote de propuestas, sin autoridad. Ver skill qap-memory.',
    envelope + ' items',
    '',
  ],
  qap_retract: [
    'preview solo lee con system y target (corrida, afirmación o respaldo E0). apply y request exigen run_id, lease_token y op_id. Motiva lo ajeno.',
    'system op target',
    'run_id lease_token op_id reason',
  ],
}
export const catalog = Object.entries(definitions).map(([name, [description, required, optional]], i) => {
  const keys = (required + ' ' + optional).trim().split(' ')
  const properties = Object.fromEntries(
    keys.map((k) => [k, k === 'scope' && name === 'qap_doc' ? text : (shapes[k] ?? text)]),
  )
  if (properties.op)
    properties.op = {
      type: 'string',
      enum:
        name === 'qap_work' ? ['start', 'checkpoint', 'resume', 'finish'] : ['preview', 'apply', 'request'],
    }
  if (properties.kind) properties.kind = { type: 'string', enum: ['ficha'] }
  if (name === 'qap_recall') properties.scope = axes
  return {
    name,
    description,
    annotations: { readOnlyHint: i < 4, destructiveHint: i === 6, openWorldHint: false },
    inputSchema: {
      type: 'object' as const,
      properties,
      required: required.split(' '),
      ...(name === 'qap_retract'
        ? {
            anyOf: [
              { properties: { op: choice('preview') } },
              { required: ['op_id', 'run_id', 'lease_token'] },
            ],
          }
        : {}),
      additionalProperties: false,
    },
  }
})
export function validate(name: string, a: Row) {
  const def = catalog.find((d) => d.name === name)
  need(def, 'herramienta del catálogo MCP')
  const { properties, required } = def.inputSchema
  fields(a, Object.keys(properties).join(' '))
  for (const k of required) need(Object.hasOwn(a, k), 'campo ' + k)
  for (const [k, v] of Object.entries(a)) {
    const t = properties[k].type
    if (t === 'string') str(v, k, 2000)
    else
      need(
        t === 'array'
          ? Array.isArray(v)
          : t === 'integer'
            ? Number.isSafeInteger(v)
            : v !== null && typeof v === t && !Array.isArray(v),
        k + ' de tipo ' + t,
      )
  }
  if (name === 'qap_work') {
    const allowed: Row = {
      start: 'system create_system goal markers environment harness model',
      resume: 'system run_id harness model',
      checkpoint: 'system run_id lease_token summary next work_items markers release',
      finish: 'system run_id lease_token summary next work_items',
    }
    need(Object.hasOwn(allowed, a.op), 'start, resume, checkpoint o finish')
    fields(a, 'op op_id ' + allowed[a.op])
    if (a.op === 'start') need(!!a.create_system !== !!a.system, 'system o create_system, solo uno')
  }
  if (name === 'qap_retract' && a.op !== 'preview')
    for (const field of envelope.split(' ')) need(Object.hasOwn(a, field), 'campo ' + field)
  if (name === 'qap_retract') need(['preview', 'apply', 'request'].includes(a.op), 'preview, apply o request')
  return def.annotations.readOnlyHint
}
