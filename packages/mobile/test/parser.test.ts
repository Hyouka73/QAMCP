import { describe, expect, it } from 'vitest';

import { flattenHierarchy, parseHierarchyXml, type UiNode } from '../src/index.js';

import { screen, unwrap } from './helpers.js';

const NODE = '<node index="0" text="" class="a" enabled="true" bounds="[0,0][10,10]"';
const wrap = (body: string): string => `<hierarchy rotation="0">${body}</hierarchy>`;
const failure = (xml: string, limits = {}): { code: string; message: string } => {
  const result = parseHierarchyXml(xml, limits);
  if (result.ok) throw new Error('se esperaba un fallo');
  return { code: result.error.code, message: result.error.message };
};
const firstNode = (xml: string): UiNode => {
  const node = unwrap(parseHierarchyXml(xml)).roots[0];
  if (!node) throw new Error('sin nodos');
  return node;
};

describe('parseHierarchyXml', () => {
  it('modela todos los atributos, la ruta, los bounds y el centro', () => {
    const email = flattenHierarchy(screen('login')).find((node) => node.resourceId.endsWith('/email'));
    expect(email).toEqual({
      path: '/0/0/2',
      index: 2,
      text: 'Correo',
      resourceId: 'com.example.shop:id/email',
      className: 'android.widget.EditText',
      packageName: 'com.example.shop',
      contentDesc: '',
      checkable: false,
      checked: false,
      clickable: true,
      enabled: true,
      focusable: true,
      focused: true,
      scrollable: false,
      longClickable: true,
      password: false,
      selected: false,
      bounds: { x1: 60, y1: 500, x2: 1020, y2: 640 },
      center: { x: 540, y: 570 },
      inWebView: false,
      extra: { hint: 'Correo' },
      children: [],
    });
  });

  it('marca el WebView y su subárbol, y conserva la rotación', () => {
    const hierarchy = screen('webview-landscape');
    expect(hierarchy.rotation).toBe(1);
    expect(flattenHierarchy(hierarchy).map((node) => [node.path, node.inWebView])).toEqual([
      ['/0', false],
      ['/0/0', false],
      ['/0/1', true],
      ['/0/1/0', true],
      ['/0/1/0/0', true],
      ['/0/1/0/1', true],
    ]);
  });

  it('decodifica entidades y atributos extra', () => {
    const node = screen('entities').roots[0]?.children[0];
    expect(node?.text).toBe('Tom & "Jerry" <3\nsegunda línea');
    expect(node?.contentDesc).toBe("it's\nok");
    expect(node?.extra).toEqual({ 'drawing-order': '2', hint: 'a & b', displayed: 'true' });
    expect(firstNode(wrap('<node text="&#x41;&#66;&apos;&#55357;&#56832;&amp;lt;"/>')).text).toBe("AB'\u{1F600}&lt;");
  });

  it('normaliza saltos literales, admite BOM, comentarios y comillas simples', () => {
    expect(firstNode(`\uFEFF<?xml version="1.0"?>\n<!-- c -->${wrap("<node text='a\nb \"c\"' />")}\n`).text).toBe('a b "c"');
  });

  it('deja center en null para bounds ausentes, vacíos o invertidos', () => {
    for (const bounds of ['', 'bounds="[0,0][0,0]"', 'bounds="[10,10][5,20]"']) {
      expect(firstNode(wrap(`<node ${bounds}/>`)).center).toBeNull();
    }
    expect(firstNode(wrap('<node bounds="[-10,-20][30,40]"/>')).center).toEqual({ x: 10, y: 10 });
  });

  it('un atributo __proto__ no altera prototipos', () => {
    const { extra } = firstNode(wrap('<node __proto__="x"/>'));
    expect(Object.entries(extra)).toEqual([['__proto__', 'x']]);
    expect(Object.getPrototypeOf(extra)).toBe(Object.prototype);
  });

  it.each([
    ['<!DOCTYPE hierarchy><hierarchy/>', 'xml_forbidden_declaration', 'No se admiten declaraciones DOCTYPE ni ENTITY.'],
    ['<!ENTITY x "y"><hierarchy/>', 'xml_forbidden_declaration', 'No se admiten declaraciones DOCTYPE ni ENTITY.'],
    ['<?xml version="1.0"?><!doctype x>', 'xml_forbidden_declaration', 'No se admiten declaraciones DOCTYPE ni ENTITY.'],
    ['', 'xml_truncated', 'La jerarquía está vacía.'],
    [`<hierarchy rotation="0">${NODE}>`, 'xml_truncated', 'La jerarquía termina con elementos sin cerrar.'],
    ['<hierarchy rotation="0"><node text="cort', 'xml_truncated', 'La jerarquía termina dentro de una etiqueta.'],
    ['<hierarchy rotation="0"><node text', 'xml_truncated', 'La jerarquía termina dentro de una etiqueta.'],
    ['<hierarchy rotation="0"></hier', 'xml_truncated', 'La jerarquía termina dentro de una etiqueta.'],
    ['<hierarchy><!-- x', 'xml_truncated', 'Comentario XML sin cerrar.'],
    ['<html></html>', 'xml_malformed', 'El elemento raíz debe ser <hierarchy>.'],
    [wrap('<window/>'), 'xml_malformed', 'Solo se admiten elementos <node>.'],
    [wrap('texto'), 'xml_malformed', 'Texto inesperado fuera de atributos.'],
    [wrap(`${NODE}></hierarchy>`), 'xml_malformed', 'Etiqueta de cierre inesperada.'],
    [`${wrap('')}<hierarchy/>`, 'xml_malformed', 'Contenido después del elemento raíz.'],
    [wrap('<node text="a" text="b"/>'), 'xml_malformed', 'Atributo XML duplicado.'],
    [wrap('<node text=a/>'), 'xml_malformed', 'Atributo XML inválido.'],
    [wrap('<node text="a & b"/>'), 'xml_malformed', 'Referencia de entidad XML inválida.'],
    [wrap('<node text="&nbsp;"/>'), 'xml_malformed', 'Referencia de entidad XML inválida.'],
    [wrap('<node text="&#0;"/>'), 'xml_malformed', 'Referencia de entidad XML inválida.'],
    [wrap('<node text="&#x110000;"/>'), 'xml_malformed', 'Referencia de entidad XML inválida.'],
    [wrap('<node text="&#55357;"/>'), 'xml_malformed', 'Referencia de entidad XML inválida.'],
    [wrap('<node enabled="yes"/>'), 'xml_invalid_attribute', 'Atributo enabled inválido.'],
    [wrap('<node bounds="[0,0]"/>'), 'xml_invalid_attribute', 'Atributo bounds inválido.'],
    [wrap('<node index="x"/>'), 'xml_invalid_attribute', 'Atributo index inválido.'],
    ['<hierarchy rotation="9"/>', 'xml_invalid_attribute', 'Atributo rotation inválido.'],
  ])('rechaza %j', (xml, code, message) => {
    expect(failure(xml)).toEqual({ code, message });
  });

  it('acota tamaño, profundidad y número de nodos', () => {
    const nested = (depth: number): string => wrap('<node>'.repeat(depth) + '</node>'.repeat(depth));
    expect(flattenHierarchy(unwrap(parseHierarchyXml(nested(256)))).at(-1)?.path).toHaveLength(512);
    expect(failure(nested(257))).toEqual({ code: 'xml_too_deep', message: 'La jerarquía supera 256 niveles.' });
    expect(failure(wrap('<node/><node/>'), { maxNodes: 1 })).toEqual({
      code: 'xml_too_many_nodes',
      message: 'La jerarquía supera 1 nodos.',
    });
    // 'é' ocupa 2 bytes: el límite es en bytes, no en caracteres.
    const xml = wrap('<node text="é"/>');
    expect(parseHierarchyXml(xml, { maxBytes: xml.length + 1 }).ok).toBe(true);
    expect(failure(xml, { maxBytes: xml.length })).toEqual({
      code: 'xml_too_large',
      message: `La jerarquía supera ${xml.length} bytes.`,
    });
  });
});
