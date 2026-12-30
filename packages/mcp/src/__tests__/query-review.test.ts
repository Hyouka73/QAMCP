import { readFormParts } from '@qap/playwright-adapter';
import { describe, expect, it } from 'vitest';

import { reviewQuery, sameQuery, type PageWrite, type QueryOffer, type QueryScope } from '../queries/review.js';
import { readParts } from '../queries/strict-body.js';

const key = new Uint8Array(32).fill(7);
const scope: QueryScope = { project: 'p1', origin: 'http://127.0.0.1:4000', account: 'consulta' };
const token = 'Zk39dLmQ02xYtR7bWc81';
const json = (path: string, body: unknown, headers: Record<string, string> = {}): PageWrite => ({ method: 'POST', url: scope.origin + path, resource: 'fetch',
  headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const form = (path: string, body: string): PageWrite => ({ ...json(path, body), headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' } });
const review = (write: PageWrite, at = scope, secret?: (text: string) => boolean) => reviewQuery(write, at, key, secret);
const offer = (write: PageWrite, at = scope): QueryOffer => {
  const result = review(write, at);
  if (!('offer' in result)) throw new Error(`no se ofrece: ${result.problem}`);
  return result.offer;
};
const problem = (write: PageWrite) => { const result = review(write); return 'problem' in result ? result.problem : 'se ofrece'; };
/** Con `accepted` aceptado, ¿pasa `write`? */
const passes = (accepted: PageWrite, write: PageWrite, at = scope) => sameQuery(offer(accepted), review(write, at));

const list = { page: 1, per_page: 25, filtros: { estado: 'vigente', sucursal: 3 }, desde: '2026-01-01' };

describe('envíos que parecen consultas', () => {
  it('ofrece un listado y solo enseña el valor del estado', () => {
    const found = offer(json('/contratos/lista', { ...list, _token: token }));
    expect(found).toMatchObject({ address: '/contratos/lista', fields: ['page', 'per_page', 'filtros.estado', 'filtros.sucursal', 'desde'], operations: [{ field: 'filtros.estado', value: 'vigente' }], dates: ['desde'], sizes: { per_page: 25 } });
    expect(JSON.stringify(found)).not.toMatch(/2026-01-01|Zk39/);
    expect(found.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    ['tabla con filtros', form('/creditos/buscar', 'draw=1&start=0&length=10&order%5B0%5D%5Bcolumn%5D=2&order%5B0%5D%5Bdir%5D=asc&columns%5B0%5D%5Bdata%5D=fecha_pago&search%5Bvalue%5D=')],
    ['consulta con paginación', json('/pagos/consulta', { page: 2 })],
    ['catálogo con filtros', json('/catalogos/estados', { filtro: 'activo' })],
    ['operación de lectura', json('/ajax.php', { accion: 'listar_contratos' })],
    ['filtros escritos como texto', form('/contratos/lista', 'filtros=' + encodeURIComponent('{"estado":"vigente"}'))],
  ])('ofrece: %s', (_name, write) => { expect(problem(write)).toBe('se ofrece'); });
});

describe('lo que nunca se ofrece', () => {
  it.each(['PUT', 'PATCH', 'DELETE', 'GET'])('método %s', method => { expect(problem({ ...json('/contratos/lista', {}), method })).toBe('metodo'); });

  it.each(['/clientes/upsert', '/ticket/next', '/folio/siguiente', '/api/rpc', '/data/model/ticket', '/contratos', '/listas/upsert', '/clientes/borrar', '/lista/eliminar',
    '/buro/consulta', '/folios/get', '/token/get', '/contratos/lista/7', '/contratos/lista%2Fborrar', '/contratos//lista', '/usuarios/123-abc/lista', '/lista/nueva', '/listo', '/listeners'])('dirección %s', path => {
    expect(problem(json(path, { page: 1 }))).not.toBe('se ofrece');
  });

  it('pide una señal de lectura, y a un nombre que también sirve para crear le pide campos de búsqueda', () => {
    expect(problem(json('/contratos', { page: 1 }))).toBe('sin_senal_de_lectura');
    expect(problem(json('/consultas', { paciente: 4 }))).toBe('sin_senal_de_lectura');
    expect(problem(json('/catalogos/estados', { nombre: 'Jalisco' }))).toBe('sin_senal_de_lectura');
    expect(problem(json('/lista/clientes', { nombre: 'Ana' }))).toBe('sin_senal_de_lectura');
  });

  it.each(['_method', 'x-http-method-override'])('campo %s', name => { expect(problem(json('/contratos/lista', { [name]: 'DELETE' }))).toBe('cambia_el_metodo'); });
  it.each(['X-HTTP-Method-Override', 'x-http-method', 'x-method-override', 'x-original-url', 'x-rewrite-url', 'x-action'])('cabecera %s', name => {
    expect(problem(json('/contratos/lista', {}, { [name]: 'x' }))).toBe('cambia_el_metodo');
  });
  it.each(['document', 'ping', 'beacon', 'other'])('petición de tipo %s', resource => { expect(problem({ ...json('/contratos/lista', {}), resource })).toBe('no_es_de_la_pagina'); });
  it('otro dominio, otro puerto o una dirección con cuenta', () => {
    for (const url of ['http://otro.test/contratos/lista', 'http://127.0.0.1:4001/contratos/lista', 'http://ana:x@127.0.0.1:4000/contratos/lista']) expect(problem({ ...json('/', {}), url })).toBe('otro_dominio');
  });

  it.each(['accion', 'action', 'method', 'tipo', 'op', 'operacion', 'cmd', 'evento', 'miAccion', 'type', 'modo'])('operación sin aclarar en «%s»', name => {
    for (const value of ['borrar', 'x', '3', 'guardar', 'nomina', 'listarYBorrar', 'getNextFolio', 'upsert', '']) expect(problem(json('/contratos/lista', { [name]: value }))).toBe('operacion_no_clara');
    for (const value of [3, true, null, [], {}]) expect(problem(json('/contratos/lista', { [name]: value }))).toBe('operacion_no_clara');
    expect(problem(json('/contratos/lista', { [name]: { nombre: 'borrar' } }))).toBe('operacion_no_clara');
    expect(offer(json('/contratos/lista', { page: 1, [name]: 'listar' })).operations).toEqual([{ field: name, value: 'listar' }]);
  });

  it.each([
    ['campo que ordena algo', { eliminar: [1, 2] }], ['valor que ordena algo', { x: 'delete' }], ['marca de guardado', { guardar: true }],
    ['texto con otra petición dentro', { filtros: '{"eliminar":1}' }], ['mensaje', { mensaje: 'hola' }], ['valor en una lista', { x: ['ver', 'borrar'] }],
  ])('%s', (_name, body) => { expect(problem(json('/contratos/lista', body))).toBe('parece_accion'); });

  it('contraseñas, dinero en movimiento y contenido que no se ve', () => {
    for (const name of ['password', 'contraseña', 'userPassword', 'api_key', 'nip', 'token']) expect(problem(json('/contratos/lista', { [name]: 'algo' }))).not.toBe('se ofrece');
    expect(review(json('/contratos/lista', { nota: 'hola S3creta!' }), scope, text => text.includes('S3creta!'))).toEqual({ problem: 'dato_secreto' });
    expect(problem(json('/contratos/lista', { monto: 500, cuenta_destino: '12' }))).toBe('mueve_dinero');
    expect(problem(json('/contratos/lista', { x: 'QUJD'.repeat(30) }))).toBe('contenido_ilegible');
    expect(problem(json('/contratos/lista', { x: 'a '.repeat(40_000) }))).toBe('demasiado_grande');
    expect(problem({ ...json('/contratos/lista', {}), headers: { 'content-type': 'multipart/form-data; boundary=x' } })).toBe('contenido_ilegible');
    expect(problem({ ...json('/contratos/lista', {}), headers: { 'content-type': 'text/plain' } })).toBe('contenido_ilegible');
    for (const body of [null, '']) expect(problem({ ...json('/contratos/lista', {}), body })).toBe('contenido_ilegible');
    expect(problem(json('/contratos/lista', {}, { 'content-encoding': 'gzip' }))).toBe('contenido_ilegible');
  });
});

describe('formularios por partes', () => {
  const B = '----WebKitFormBoundaryAbCdEf0123456789';
  const part = (name: string, text: string, extra = '') => `--${B}\r\nContent-Disposition: form-data; name="${name}"${extra}\r\n\r\n${text}\r\n`;
  const parts = (path: string, content: string, type = `multipart/form-data; boundary=${B}`): PageWrite => ({ ...json(path, content), headers: { 'content-type': type } });
  const fields = (path: string, data: Record<string, string>, boundary = B) => {
    const write = parts(path, Object.entries(data).map(([name, text]) => part(name, text)).join('') + `--${B}--\r\n`);
    return { ...write, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body: write.body!.replaceAll(B, boundary) };
  };
  const plain = { page: '1', per_page: '10', 'filtros[estado]': 'vigente', desde: '2026-01-01' };

  it.each(['/fin/contract/list', '/creditaccount/requests/list', '/list/approval/page'])('ofrece %s con todos sus campos y solo el valor del estado', path => {
    const found = offer(fields(path, { ...plain, 'columns[0][data]': 'estado', 'search[value]': '', _token: token }));
    expect(found).toMatchObject({ address: path, fields: ['page', 'per_page', 'filtros.estado', 'desde', 'columns.data', 'search.value'], operations: [{ field: 'filtros.estado', value: 'vigente' }], dates: ['desde'], sizes: { per_page: 10 } });
    expect(JSON.stringify(found)).not.toMatch(/2026-01-01|Zk39|WebKit/);
  });
  it('reconoce el mismo envío con otro separador, otra página y otra fecha, y nada más', () => {
    const accepted = fields('/contratos/lista', plain);
    expect(passes(accepted, fields('/contratos/lista', { ...plain, page: '3', desde: '2026-02-01' }, '----WebKitFormBoundaryZz98765432101234'))).toBe(true);
    for (const other of [{ ...plain, 'filtros[estado]': 'vencido' }, { ...plain, cliente: '4' }, { ...plain, per_page: '11' }, { page: '1', per_page: '10', desde: '2026-01-01' }]) expect(passes(accepted, fields('/contratos/lista', other))).toBe(false);
    // Los mismos datos con otra escritura son otro envío.
    expect(passes(accepted, form('/contratos/lista', 'page=1&per_page=10&filtros%5Bestado%5D=vigente&desde=2026-01-01'))).toBe(false);
  });
  it('lee los mismos campos que anota la exploración', () => {
    const { body, headers } = fields('/contratos/lista', { ...plain, 'search[value]': '' });
    const noted = readFormParts(body, headers['content-type'])!.map(item => [item.name.replace(/\]/g, '').split('['), 'value' in item ? item.value : null]);
    expect(readParts(body, B).map(({ path, text }) => [path, text])).toEqual(noted);
  });
  it.each([
    ['/fin/contract/list', 'page rows length counts search status id_office typefilter confirmedContract sorther_code sorther_by'],
    ['/creditaccount/requests/list', 'page rows length counts search id_office status typefilter'],
    ['/list/approval/page', 'search_value status result page rows length counts'],
  ])('ofrece %s con los campos que se ven en un sistema real', (path, names) => {
    const data = Object.fromEntries(names.split(' ').map(name => [name, /^(?:page|rows|length|counts)$/.test(name) ? '10' : '']));
    expect(offer(fields(path, data))).toMatchObject({ fields: names.split(' '), operations: [] });
    for (const [name, text] of [['delete', '1'], ['status', 'borrar'], ['confirm', '1'], ['confirmar', '1']]) expect(problem(fields(path, { ...data, [name]: text })), name).toBe('parece_accion');
  });
  const STATES = ['confirmedContract', 'cancelledContract', 'approvedLoan', 'approvedPayment', 'activeUser', 'rejected_request', 'inactiveClient'];
  it.each(STATES)('«%s» con sí o no nunca acompaña a otro dato', state => {
    const others: Record<string, unknown>[] = [{ id_contract: 7 }, { id: '7' }, { contrato: 'A' }, { status: 'x' }, { typefilter: 'x' }, { filtros: { id: 7 } }, { filtros: '{"id":7}' }, { ids: [7] }, { x: true }, { x: false }, { x: null },
      { order: 7 }, { sort: '7' }, { orden: 'a7' }, { search: '7' }, { q: 'contrato 7' }, { search: { value: 'ana' } }, { rows: 'x' }, { length: '1234567' }, { desde: 'x' }, { page_id: 7 }, { accion: 'listar' }, { [state === 'activeUser' ? 'activeLoan' : 'activeUser']: 1 }];
    for (const value of [0, 1, '0', '1', true, false, 'true', 'false']) for (const other of others) {
      expect(problem(json('/contratos/lista', { page: 1, [state]: value, ...other })), JSON.stringify([value, other])).not.toBe('se ofrece');
    }
    const text = (body: Record<string, string>) => new URLSearchParams(body).toString();
    // Repartido entre la dirección y el contenido, en cualquier orden y en las tres escrituras.
    const [page, record, yes] = [{ page: '1' }, { id_contract: '7' }, { [state]: '1' }];
    for (const [address, body] of [[record, { ...page, ...yes }], [yes, { ...page, ...record }], [page, { ...record, ...yes }], [{ ...record, ...yes }, page], [{ ...page, ...yes }, record], [{ ...page, ...record }, yes]]) {
      const path = `/contratos/lista?${text(address)}`;
      for (const write of [json(path, body), form(path, text(body)), fields(path, body)]) expect(problem(write), path).not.toBe('se ofrece');
    }
    expect(problem(json('/contratos/lista', { page: 1, [state]: 1 }, { 'x-contrato': '7' }))).not.toBe('se ofrece');
    expect(problem(json('/contratos/lista/7', { page: 1, [state]: 1 }))).not.toBe('se ofrece');
  });
  it('un número en el nombre de otro campo también señala un registro, aunque vaya vacío', () => {
    const states = { page: '1', confirmedContract: '1' };
    for (const name of ['ids[7]', 'contrato_7', 'c7', 'filtros[7]', 'ids[]', 'search7']) {
      expect(problem(fields('/contratos/lista', { ...states, [name]: '' })), name).toBe('parece_accion');
      expect(problem(form(`/contratos/lista?${encodeURIComponent(name)}=`, 'page=1&confirmedContract=1')), name).toBe('parece_accion');
    }
    for (const body of [{ ids: [''] }, { ids: { c7: '' } }, { contrato_7: null }]) expect(problem(json('/contratos/lista', { ...states, ...body }))).toBe('parece_accion');
    for (const name of ['confirmedContract7', 'confirmedContract_7', 'confirmed7']) for (const text of ['', '1']) expect(problem(json('/contratos/lista', { page: 1, [name]: text })), name).toBe('parece_accion');
    // Vacío no confirma nada.
    expect(problem(fields('/contratos/lista', { page: '1', confirmedContract: '', 'ids[7]': '' }))).toBe('se ofrece');
  });
  it('el valor de un estado se enseña si el envío puede señalar un registro', () => {
    const operations = (body: unknown) => offer(json('/contratos/lista', body)).operations;
    for (const value of [1, '1', 0, 12, '-1', true, false]) expect(operations({ page: 1, id: 7, status: value })).toEqual([{ field: 'status', value: String(value) }]);
    expect(operations({ page: 1, id: 7, estatus: 3, filtros: { estado_contrato: 2 } })).toEqual([{ field: 'estatus', value: '3' }, { field: 'filtros.estado_contrato', value: '2' }]);
    expect(offer(form('/contratos/lista?id=7', 'page=1&status=1')).operations).toEqual([{ field: 'status', value: '1' }]);
    expect(offer(json('/contratos/lista', { page: 1, status: 1 }, { 'x-contrato': '7' })).operations).toEqual([{ field: 'status', value: '1' }]);
    expect(operations({ page: 1, 'ids': { c7: '' }, status: 1 })).toEqual([{ field: 'status', value: '1' }]);
    for (const [field, value] of [['status', 'liquidado'], ['autorizado', 1], ['aprobado', '1'], ['aprobada', true], ['estado_contrato', 'vigente,vencido'], ['fase', 'B'], ['esMoroso', false], ['stage', 3]] as const)
      expect(operations({ page: 1, id: 7, [field]: value }), field).toEqual([{ field, value: String(value) }]);
    expect(offer(json('/contratos/lista', { page: 1 }, { 'x-contrato': '7', 'x-estado': 'vigente' })).operations).toEqual([{ field: 'x-estado', value: 'vigente' }]);
    for (const field of ['resultado', 'decision', 'resolucion', 'idResolucion', 'dictamen']) for (const value of [2, 'negativa']) expect(operations({ page: 1, id: 7, [field]: value }), field).toEqual([{ field, value: String(value) }]);
    // Dentro de otro grupo, lo que lo nombra es el estado.
    expect(operations({ page: 1, id: 7, estado: { id: 4 } })).toEqual([{ field: 'estado.id', value: '4' }]);
    expect(operations({ page: 1, id: 7, filtros: { resolucion: { codigo: 'negativa' }, estados: [{ id: 3 }] } })).toEqual([{ field: 'filtros.resolucion.codigo', value: 'negativa' }]);
    expect(operations({ page: 1, id: 7, estado: { nombre: 'vigente' } })).toEqual([{ field: 'estado.nombre', value: 'vigente' }]);
    expect(offer(form('/contratos/lista', 'page=1&id=7&status[id]=1')).operations).toEqual([{ field: 'status.id', value: '1' }]);
    // «acreditado» es una persona, no un estado, y ordenar una tabla no cambia nada.
    for (const body of [{ page: 1, id: 7, acreditado: 17 }, { page: 1, id: 7, sucursal: { id: 3 } }, { page: 1, id: 7, columns: [{ searchable: true }] }]) expect(operations(body)).toEqual([]);
    // Sin nada que señale un registro, como antes.
    for (const body of [{ page: 1, status: 1 }, { page: 1, status: 'vigente', search: 'ana' }, { page: 1, id: 7, status: '' }, { page: 1, id: 7, aprobado: null }]) expect(operations(body)).toEqual([]);
    for (const value of [1234567, '1.5']) expect(problem(json('/contratos/lista', { page: 1, id: 7, status: value }))).toBe('valor_no_valido');
    expect(passes(json('/contratos/lista', { page: 1, id: 7, status: 1 }), json('/contratos/lista', { page: 1, id: 7, status: 2 }))).toBe(false);
  });
  it('un estado vacío se admite con otros filtros, y con sí o no enseña su valor', () => {
    for (const state of STATES) expect(offer(json('/contratos/lista', { page: 1, id_contract: 7, [state]: '' })).operations).toEqual([]);
    const browsing = { page: '1', per_page: '10', rows: '10', length: '10', counts: '0', search: 'ana', sorter_by: 'fecha', order: 'desc', desde: '2026-01-01', status: '', _token: token };
    for (const value of ['0', '1', 'true', 'false']) expect(offer(fields('/contratos/lista', { ...browsing, confirmedContract: value })).operations).toEqual([{ field: 'confirmedContract', value }]);
    expect(offer(form('/contratos/lista?confirmedContract=1', 'page=1')).operations).toEqual([{ field: 'confirmedContract', value: '1' }]);
    // Aceptado vacío, no vale con «sí».
    expect(passes(json('/contratos/lista', { page: 1, id_contract: 7, confirmedContract: '' }), json('/contratos/lista', { page: 1, id_contract: 7, confirmedContract: '1' }))).toBe(false);
  });
  it('un estado solo es un filtro en una lista por páginas, y vacío o con sí o no', () => {
    for (const text of ['', '0', '1', 'true', 'false']) expect(problem(json('/contratos/lista', { page: 1, confirmedContract: text })), text).toBe('se ofrece');
    for (const text of ['7', 'x', 'delete', '[]', '{"a":1}']) expect(problem(json('/contratos/lista', { page: 1, confirmedContract: text })), text).not.toBe('se ofrece');
    for (const value of [[], {}, [1], { id: 1 }]) expect(problem(json('/contratos/lista', { page: 1, confirmedContract: value }))).not.toBe('se ofrece');
    for (const name of ['confirmed', 'confirmContract', 'confirmedDelete', 'confirmedContractId', 'confirmedPassword', 'confirmedAction', 'approvePayment']) expect(problem(json('/contratos/lista', { page: 1, [name]: '1' })), name).not.toBe('se ofrece');
    expect(problem(json('/contratos/lista', { search: 'a', confirmedContract: '1' }))).toBe('parece_accion');
    expect(problem(json('/contratos/consulta', { page: 1, confirmedContract: '1' }))).toBe('parece_accion');
    expect(problem(json('/contratos/lista', { page: 1, datos: { confirmedContract: '1' } }))).toBe('parece_accion');
    // Un valor distinto es otro envío.
    expect(passes(json('/contratos/lista', { page: 1, confirmedContract: '0' }), json('/contratos/lista', { page: 1, confirmedContract: '1' }))).toBe(false);
  });
  it('nombres con los que se ordena o se filtra, y no los que se les parecen', () => {
    for (const name of ['sorter', 'sorter_by', 'sortherCode', 'sortedBy', 'typefilter', 'statusfilter']) expect(problem(json('/contratos/lista', { page: 1, [name]: 'x' })), name).toBe('se ofrece');
    for (const name of ['sortear', 'sorter_delete', 'deletefilter', 'typefilter_delete', 'savefilter']) expect(problem(json('/contratos/lista', { page: 1, [name]: 'x' })), name).not.toBe('se ofrece');
    for (const name of ['sorter_by', 'typefilter']) expect(problem(json('/contratos/lista', { page: 1, [name]: 'delete' })), name).toBe('parece_accion');
  });
  it('pide lo mismo que al JSON', () => {
    for (const [name, text] of [['accion', 'borrar'], ['tipo', '3'], ['eliminar', '1'], ['x', 'delete'], ['x', 'una frase cualquiera'], ['filtros', '{"eliminar":1}'], ['password', 'algo'], ['_method', 'DELETE'], ['mensaje', 'hola'],
      ['x', '0x44454c455445'], ['idempotencyKey', 'abc'], ['_charset_', 'utf-7'], ['page', 'uno'], ['a.b', '1'], ['operations', '1']]) expect(problem(fields('/contratos/lista', { page: '1', [name]: text })), name).not.toBe('se ofrece');
    expect(problem(fields('/contratos/borrar', plain))).toBe('parece_accion');
    expect(problem(fields('/contratos/guardar_datos', plain))).not.toBe('se ofrece');
    expect(problem(fields('/graphql', { query: '{ clientes { id } }' }))).toBe('graphql_ilegible');
    expect(offer(fields('/contratos/lista', { page: '1', accion: 'listar' })).operations).toEqual([{ field: 'accion', value: 'listar' }]);
  });
  it.each([
    ['un archivo', part('page', '1') + part('x', 'hola', '; filename="a.txt"')], ['un archivo sin nombre', part('x', '', '; filename=""')], ['un nombre de archivo con códigos', part('x', 'a', "; filename*=utf-8''a.txt")],
    ['una parte con tipo', part('page', '1').replace('\r\n\r\n', '\r\nContent-Type: application/json\r\n\r\n')],
  ])('nunca con %s', (_name, content) => { expect(problem(parts('/contratos/lista', content + `--${B}--\r\n`))).toBe('lleva_archivos'); });
  it.each([
    ['sin cerrar', part('page', '1')], ['algo antes', 'x\r\n' + part('page', '1') + `--${B}--\r\n`], ['algo después', part('page', '1') + `--${B}--\r\nx`], ['dos cierres', part('page', '1') + `--${B}--\r\n--${B}--\r\n`],
    ['el separador dentro', part('page', '1') + part('x', `a\n--${B}`) + `--${B}--\r\n`], ['saltos sin retorno', (part('page', '1') + `--${B}--\r\n`).replaceAll('\r', '')],
    ['otra cabecera', part('page', '1').replace('\r\n\r\n', '\r\nX-Otra: 1\r\n\r\n') + `--${B}--\r\n`], ['un segundo nombre', part('page', '1', '; name="borrar"') + `--${B}--\r\n`],
    ['nombre sin comillas', part('page', '1').replace('"page"', 'page') + `--${B}--\r\n`], ['nombre con códigos', part('p%22age', '1') + `--${B}--\r\n`], ['varias líneas', part('page', '1') + part('q', 'a\r\nb') + `--${B}--\r\n`],
    ['sin nombre', part('', '1') + `--${B}--\r\n`], ['parte vacía', `--${B}\r\n\r\n1\r\n--${B}--\r\n`],
  ])('no se entiende: %s', (_name, content) => { expect(problem(parts('/contratos/lista', content))).toBe('contenido_ilegible'); });
  it('un campo repetido, o un tipo que no es el del navegador', () => {
    expect(problem(parts('/contratos/lista', part('page', '1') + part('Page', '2') + `--${B}--\r\n`))).toBe('campos_repetidos');
    expect(problem({ ...fields('/contratos/lista', plain), url: scope.origin + '/contratos/lista?page=1' })).toBe('campos_repetidos');
    const body = fields('/contratos/lista', plain).body;
    for (const type of ['multipart/form-data', `multipart/form-data; boundary="${B}"`, `multipart/form-data; boundary=${B}; charset=utf-7`, `multipart/form-data; boundary=${B}; boundary=otro1234567`, `multipart/mixed; boundary=${B}`, 'multipart/form-data; boundary=otro1234567']) expect(problem(parts('/contratos/lista', body, type)), type).toBe('contenido_ilegible');
  });
});

describe('lo que QAP no entiende entero', () => {
  it.each([
    'DELETE FROM creditos WHERE id=5', 'select nombre from clientes', 'DROP TABLE creditos', 'delete', 'x; borrar', 'DELETE/**/FROM creditos', '$out', 'db.creditos.remove({})', '<b>x</b>', 'https://otro.test/x',
    'estado = 1', 'RGVsZXRlIGNyZWRpdG8x', '%44ELETE', 'ＤＥＬＥＴＥ', 'dеlete', 'a'.repeat(61), 'una frase cualquiera', 'función()', 'id:5', '=1+1', '0x44454c455445', '44454c455445', 'REVMRVRF', 'RGVsZXRl', 'x_RGVsZXRl', 'a1b2c3', '3f2a9c1e-77aa-4b1c-9d2e-0a1b2c3d4e5f',
  ])('un campo con «%s»', text => {
    for (const field of ['query', 'filtro', 'x', 'value', 'columns']) expect(problem(json('/contratos/lista', { page: 1, [field]: text }))).not.toBe('se ofrece');
    expect(problem(json('/contratos/lista', { page: 1, filtros: { x: [text] } }))).not.toBe('se ofrece');
    expect(problem(json('/contratos/lista', { page: 1, filtros: JSON.stringify({ x: text }) }))).not.toBe('se ofrece');
    expect(problem(json('/contratos/lista', { page: 1 }, { 'x-sucursal': text }))).not.toBe('se ofrece');
    expect(problem(form('/contratos/lista', 'page=1&query=' + encodeURIComponent(text)))).not.toBe('se ofrece');
    expect(problem(json('/graphql', { query: `{ contratos(filtro: { x: [${JSON.stringify(text)}] }) { id } }` }))).not.toBe('se ofrece');
    expect(problem(json('/graphql', { query: `query($a: String = ${JSON.stringify(text)}) { contratos(x: $a) { id } }` }))).not.toBe('se ofrece');
    expect(problem(json('/graphql', { query: '{ contratos { id } }', variables: { x: text } }))).not.toBe('se ofrece');
  });
  it('una orden no se esconde en lo que la persona busca', () => {
    for (const text of ['DELETE FROM creditos', 'DROP TABLE x', 'borrar 5', "x' OR 1=1", 'a; b']) expect(problem(json('/contratos/lista', { page: 1, buscar: text }))).not.toBe('se ofrece');
    for (const text of ['Ana López', "O'Brien, S.A.", '7', '']) expect(problem(json('/contratos/lista', { page: 1, buscar: text }))).toBe('se ofrece');
  });
  it.each(['$out', '$where', 'where', 'pipeline', 'expresion', 'sql', 'script'])('un campo «%s»', name => {
    for (const body of [{ page: 1, [name]: 'x' }, { page: 1, filtros: { [name]: { x: 1 } } }]) expect(problem(json('/contratos/lista', body))).not.toBe('se ofrece');
  });
  it('valores corrientes sí', () => {
    for (const text of ['vigente', 'en-curso', 'fecha_pago', 'MX', '12.50', '-1', '2026-01-01', '1,2,3', 'Jalisco', 'México', 'Q1', 'zona12', 'VIGENTES', 'activo', 'fechaInicio', 'sucursal_3']) expect([text, problem(json('/contratos/lista', { page: 1, estado: text }))]).toEqual([text, 'se ofrece']);
  });
});

describe('cabeceras', () => {
  it.each(['x-operacion', 'x-op', 'x-comando', 'x-tipo', 'x-operation-name'])('%s elige la operación: valor de lectura y a la vista', name => {
    for (const value of ['7', 'borrar', '', 'x', 'listar, borrar']) expect(problem(json('/contratos/lista', { page: 1 }, { [name]: value }))).toBe('operacion_no_clara');
    const found = offer(json('/contratos/lista', { page: 1 }, { [name]: 'listar' }));
    expect([found.operations, found.fields]).toEqual([[{ field: name, value: 'listar' }], [name, 'page']]);
  });
  it('la que QAP no reenvía, o no entiende, impide ofrecerla', () => {
    for (const name of ['soapaction', 'action', 'if-match', 'range', 'operacion', 'x_op']) expect(problem(json('/contratos/lista', { page: 1 }, { [name]: 'listar' }))).toBe('cabecera_no_clara');
    expect(problem(json('/contratos/lista', { page: 1 }, { accept: 'application/json;op=delete' }))).toBe('cabecera_no_clara');
    expect(problem(json('/contratos/lista', { page: 1 }, { 'x-api-key': 'abc' }))).toBe('dato_secreto');
    expect(problem(json('/contratos/lista', { page: 1 }, { 'x-real-ip': '1' }))).toBe('cambia_el_metodo');
  });
  it.each(['x-idempotency-key', 'x-idempotent'])('%s acompaña a envíos que cambian algo', name => {
    expect(problem(json('/contratos/lista', { page: 1 }, { [name]: 'abc' }))).toBe('parece_accion');
    expect(problem(json('/contratos/lista', { page: 1, idempotencyKey: 'abc' }))).toBe('parece_accion');
  });
  it('las del navegador no estorban y las demás se enseñan', () => {
    const usual = { accept: 'application/json, text/plain, */*', 'accept-language': 'es-MX', 'user-agent': 'x', referer: scope.origin + '/', 'sec-ch-ua': '"x"', 'sec-fetch-mode': 'cors', 'x-requested-with': 'XMLHttpRequest' };
    expect(offer(json('/contratos/lista', { page: 1 }, { ...usual, 'x-sucursal': '3' })).fields).toEqual(['x-sucursal', 'page']);
  });
});

describe('crear algo no es leer', () => {
  it.each<[string, object]>([
    ['/filtro', { nombre: 'mio', compartido: true }], ['/filtros', { nombre: 'mio', filtros: { estado: 1 } }], ['/filtro', { filtros: { estado: 1 } }], ['/listas/lista', { nombre: 'mia', descripcion: 'x' }],
    ['/listas/lista', { nombre: 'mia', fecha_inicio: '2026-01-01' }], ['/listas/lista', { nombre: 'mia', limite: 5 }], ['/listas/lista', { nombre: 'mia', orden: 3 }], ['/lista', { cliente: 4 }], ['/contratos/lista', {}],
    ['/api/listas', { datos: { nombre: 'mia' }, limite: 5 }], ['/listas/lista', { datos: [{ titulo: 'mia' }], filtros: { a: 1 } }],
    ['/contratos/buscar', { nombre: 'x', compartido: true }], ['/listas/lista', { page: 1, descripcion: 'x' }], ['/queries', { name: 'x', query: 'y' }],
  ])('%s %j', (path, body) => { expect(problem(json(path, body))).not.toBe('se ofrece'); });
  it('buscar por nombre sí', () => {
    for (const [path, body] of [['/clientes/lista', { nombre: 'Ana', page: 1 }], ['/clientes/buscar', { nombre: 'Ana' }], ['/clientes/lista', { filtros: { nombre: 'Ana' } }], ['/filtros/lista', { page: 1 }]] as const) expect([path, problem(json(path, body))]).toEqual([path, 'se ofrece']);
  });
});

describe('campos repetidos', () => {
  it.each(['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"a":1,"A":2}', '{"x":{"a":1,"b":2,"\\u0061":3}}', '{"x":[{"a":1,"a":2}]}', '{"filtros":"{\\"a\\":1,\\"a\\":2}"}'])('JSON %s', body => {
    expect(problem(json('/contratos/lista', body))).toBe('campos_repetidos');
  });
  it.each(['a=1&a=2', 'a=1&%61=2', 'a=1&A=2', 'a[b]=1&a[b]=2', 'a=1&a[b]=2', 'a[b]=1&a=2', 'a[]=1&a[]=2'])('formulario %s', body => { expect(problem(form('/contratos/lista', body))).toBe('campos_repetidos'); });
  it('el mismo campo en la dirección y en el contenido', () => {
    expect(problem(json('/contratos/lista?estado=1', { estado: 2 }))).toBe('campos_repetidos');
    expect(problem(json('/contratos/lista?accion=borrar', {}))).toBe('operacion_no_clara');
  });
  it.each(['{"a":1', '{"a":1}{"b":2}', "{'a':1}", '{"a":01}', '{"a":1,}', '{"a":NaN}', '\uFEFF{"a":1}', '"a"', '{"a\u0000":1}', '{"a":1}//x'])('JSON que no se lee entero: %j', body => {
    expect(problem(json('/contratos/lista', body))).toBe('contenido_ilegible');
  });
  it.each(['{"__proto__":{"a":1}}', '{"a b":1}', '{"nómbre":1}', '{"cliente_12345":1}', '{"":1}'])('nombre raro: %s', body => { expect(problem(json('/contratos/lista', body))).toBe('nombre_raro'); });
  it('varias operaciones juntas', () => {
    expect(problem(json('/contratos/lista', '[{"a":1}]'))).toBe('varias_operaciones');
    for (const name of ['calls', 'batch', 'operations']) {
      expect(problem(json('/contratos/lista', { [name]: [{ x: 1 }] }))).toBe('varias_operaciones');
      expect(problem(json('/contratos/lista', { components: [{ [name]: [] }] }))).toBe('varias_operaciones');
    }
  });
});

describe('una sola huella de toda la petición', () => {
  const base = json('/contratos/lista', { ...list, _token: token }, { 'x-csrf-token': token, 'x-sucursal': '3' });
  const changed = (extra: object, headers: Record<string, string> = {}) => json('/contratos/lista', { ...list, _token: token, ...extra }, { 'x-csrf-token': token, 'x-sucursal': '3', ...headers });

  it('deja variar la página, un tamaño menor, el testigo y las fechas', () => {
    expect(passes(base, base)).toBe(true);
    expect(passes(base, changed({ page: 9 }))).toBe(true);
    expect(passes(base, changed({ per_page: 10 }))).toBe(true);
    expect(passes(base, changed({ desde: '2025-12-31' }))).toBe(true);
    expect(passes(base, changed({ _token: 'otroTestigo0123456789' }, { 'x-csrf-token': 'otroTestigo0123456789' }))).toBe(true);
  });

  it.each<[string, object, Record<string, string>?]>([
    ['un tamaño mayor', { per_page: 26 }], ['una página que no es un entero', { page: '1 OR 1' }], ['otro tipo de página', { page: '1' }], ['página negativa', { page: -1 }],
    ['otro filtro', { filtros: { estado: 'cancelable', sucursal: 3 } }], ['otra sucursal', { filtros: { estado: 'vigente', sucursal: 4 } }], ['otro tipo', { filtros: { estado: 'vigente', sucursal: '3' } }],
    ['un campo más', { cliente: 1 }], ['una fecha imposible', { desde: '2026-02-31' }], ['otra forma de fecha', { desde: '01/01/2026' }], ['una fecha con algo detrás', { desde: '2026-01-01; borrar' }],
    ['un testigo sin su forma', { _token: 'borrar' }], ['una cabecera distinta', {}, { 'x-sucursal': '4' }], ['una cabecera más', {}, { 'x-otra': '1' }],
  ])('bloquea %s', (_name, extra, headers) => { expect(passes(base, changed(extra, headers))).toBe(false); });

  it('bloquea otra dirección, otra cuenta, otro proyecto y otro formato', () => {
    expect(passes(base, { ...base, url: scope.origin + '/pagos/lista' })).toBe(false);
    expect(passes(base, { ...base, url: scope.origin + '/contratos/lista?x=1' })).toBe(false);
    expect(passes(base, base, { ...scope, account: 'otra' })).toBe(false);
    expect(passes(base, base, { ...scope, project: 'p2' })).toBe(false);
    expect(passes(json('/contratos/buscar', { a: 'b' }), form('/contratos/buscar', 'a=b'))).toBe(false);
    expect(sameQuery(offer(base), reviewQuery(base, scope, new Uint8Array(32).fill(8)))).toBe(false);
  });

  it('un límite dentro de otro grupo no es el tamaño de la página', () => {
    const credit = (limite: number) => json('/creditos/lista', { page: 1, credito: { limite } });
    expect(offer(credit(50)).sizes).toEqual({});
    expect(passes(credit(50), credit(40))).toBe(false);
  });

  it('un campo no se hace pasar por otro', () => {
    expect(passes(json('/contratos/buscar', { a: 'x', b: 'y' }), json('/contratos/buscar', { a: 'y', b: 'x' }))).toBe(false);
    expect(passes(json('/contratos/buscar', { a: ['x', 'y'] }), json('/contratos/buscar', { a: ['y', 'x'] }))).toBe(false);
    expect(passes(json('/contratos/lista', { desde: '2026-01-01' }), json('/contratos/lista', { hasta: '2026-01-01' }))).toBe(false);
    expect(passes(json('/contratos/buscar?a=1', { b: 1 }), json('/contratos/buscar?b=1', { a: 1 }))).toBe(false);
  });
});

describe('GraphQL', () => {
  const query = (source: string, extra: object = {}) => json('/graphql', { query: source, ...extra });
  it('ofrece una única consulta y enseña qué pide', () => {
    expect(offer(query('query Contratos($page: Int) { contratos(page: $page) { id pagos { total } } }', { operationName: 'Contratos', variables: { page: 1 } }))).toMatchObject({ graphql: ['contratos(page).id', 'contratos(page).pagos.total'] });
    expect(passes(query('{ contratos { id } }', { variables: { page: 1 } }), query('{ contratos { id } }', { variables: { page: 2 } }))).toBe(true);
    expect(passes(query('{ contratos { id } }'), query('{ contratos { id saldo } }'))).toBe(false);
  });
  it.each([
    ['mutation { borrar(id: 1) { id } }', 'graphql_no_es_consulta'], ['subscription { pagos { id } }', 'graphql_no_es_consulta'],
    ['# query\nmutation { x }', 'graphql_no_es_consulta'], ['query A { a } mutation B { b }', 'varias_operaciones'], ['query A { a } query B { b }', 'varias_operaciones'],
    ['{ eliminarCliente(id: 1) { id } }', 'parece_accion'], ['{ lista: enviarCorreo { id } }', 'parece_accion'], ['{ siguienteFolio }', 'parece_accion'], ['{ contratos { id } nextTicket }', 'parece_accion'],
    ['{ contratos(accion: "borrar") { id } }', 'operacion_no_clara'], ['{ contratos(accion: BORRAR) { id } }', 'operacion_no_clara'], ['{ contratos(filtro: { eliminar: 1 }) { id } }', 'parece_accion'],
    ['{ batch { a } }', 'varias_operaciones'], ['{ ...F } fragment F on Query { borrar }', 'graphql_ilegible'], ['{ ... on Query { borrar } }', 'graphql_ilegible'],
    ['{ contratos @ejecuta { id } }', 'graphql_ilegible'], ['{ contratos { id }', 'graphql_ilegible'], ['{ __schema { types { name } } }', 'graphql_ilegible'], ['type A { a: Int }', 'graphql_ilegible'],
  ])('no ofrece %s', (source, expected) => { expect(problem(query(source))).toBe(expected); });
  it.each([
    '{ clientes { borrar(id: 5) } }', '{ admin { deleteUser } }', '{ admin { a { b { eliminar } } } }', '{ admin { x: deleteUser { id } } }', '{ admin { ... on Admin { deleteUser } } }', '{ admin { ...F } } fragment F on Admin { a { deleteUser } }',
    '{ admin { ...F } } fragment F on Admin { a { ...G } } fragment G on A { deleteUser }', '{ admin { ...F } } fragment F on Admin { ...F }', '{ admin { ...F } }', '{ admin { id } } fragment F on Admin { id }',
    '{ clientes(acciones: ["borrar"]) { id } }', '{ clientes(x: ["borrar"]) { id } }', '{ clientes(x: [[BORRAR]]) { id } }', '{ clientes(accion: ["listar"]) { id } }', '{ clientes(x: { accion: 7 }) { id } }', '{ clientes { pagos(accion: "borrar") { id } } }',
    'query($a: String) { clientes(accion: $a) { id } }', 'query($a: String = "borrar") { clientes(x: $a) { id } }', 'query($a: DeleteInput) { clientes(x: $a) { id } }', '{ clientes { batch { id } } }', '{ clientes { __schema { x } } }', '{ clientes(password: "x") { id } }',
  ])('mira todos los niveles: %s', source => { expect(problem(query(source))).not.toBe('se ofrece'); });
  it('enseña todo lo que pide y el valor que elige la operación', () => {
    expect(offer(query('{ clientes(accion: "listar", estado: 1) { id ...F ... on Cliente { saldo } } } fragment F on Cliente { pagos { total __typename } }'))).toMatchObject({
      graphql: ['clientes(accion, estado).id', 'clientes(accion, estado).pagos.total', 'clientes(accion, estado).saldo'], operations: [{ field: 'accion', value: 'listar' }, { field: 'estado', value: '1' }] });
  });
  it('enseña un estado de GraphQL en un grupo, con sí o no, o en una variable', () => {
    expect(offer(query('{ clientes(id: 7, filtro: { estado: { id: 4 } }, autorizado: true) { id } }')).operations).toEqual([{ field: 'filtro.estado.id', value: '4' }, { field: 'autorizado', value: 'true' }]);
    expect(offer(query('query($e: Int, $c: Int) { clientes(id: $c, decision: $e) { id } }', { variables: { e: 2, c: 7 } })).operations).toEqual([{ field: 'decision', value: '2' }]);
    // El registro escrito en la consulta y el estado en una variable, sin nada más.
    expect(offer(query('query($e: Int) { clientes(id: 7, decision: $e) { id } }', { variables: { e: 2 } })).operations).toEqual([{ field: 'decision', value: '2' }]);
    // El valor por defecto de la variable, también dentro de un grupo.
    expect(offer(query('query($e: Int = 2) { clientes(id: 7, decision: $e) { id } }')).operations).toEqual([{ field: 'decision', value: '2' }]);
    expect(offer(query('query($e: Int = 4) { clientes(id: 7, filtro: { estado: { id: $e } }) { id } }')).operations).toEqual([{ field: 'filtro.estado.id', value: '4' }]);
  });
  it('ni consultas guardadas, ni por lotes, ni con otro nombre, ni fuera de JSON', () => {
    for (const body of [{ id: 'abc' }, { extensions: { persistedQuery: { sha256Hash: 'ab' } } }, { query: '{ a }', extensions: {} }, { query: null }, { operationName: 'A', variables: {} }]) expect(problem(json('/graphql', body))).toBe('graphql_ilegible');
    expect(problem(json('/graphql', [{ query: '{ a }' }]))).toBe('varias_operaciones');
    expect(problem(query('query A { a }', { operationName: 'B' }))).toBe('graphql_ilegible');
    expect(problem(form('/contratos/lista', 'query=' + encodeURIComponent('mutation { x }')))).toBe('graphql_ilegible');
    expect(problem(json('/contratos/lista', { query: 'mutation { x }' }))).toBe('graphql_no_es_consulta');
    expect(problem(query('{ a }', { variables: { accion: 'borrar' } }))).toBe('operacion_no_clara');
  });
  it('aguanta consultas hechas para agotarlo', () => {
    expect(problem(query('{ a '.repeat(12_000)))).toBe('graphql_ilegible');
    expect(problem(json('/contratos/lista', '{"a":'.repeat(9_000) + '1' + '}'.repeat(9_000)))).toBe('demasiado_grande');
  });
});
