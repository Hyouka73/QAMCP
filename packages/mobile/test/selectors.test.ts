import { describe, expect, it } from 'vitest';

import { resolveSelector, validateSelector, type MobileSelector } from '../src/index.js';

import { errorCode, screen, unwrap } from './helpers.js';

const R = 'com.example.shop:id/';
const BUTTON = 'android.widget.Button';

describe('resolveSelector', () => {
  it.each<[string, MobileSelector, string]>([
    ['resource-id', { resourceId: `${R}login` }, '/0/0/4'],
    ['content-desc', { contentDesc: 'Volver' }, '/0/0/0'],
    ['content-desc contiene', { contentDesc: { contains: 'olve' } }, '/0/0/0'],
    ['text', { text: 'ENTRAR' }, '/0/0/4'],
    ['text exact', { text: { exact: 'ENTRAR' } }, '/0/0/4'],
    ['text contains', { text: { contains: 'cuenta' } }, '/0/0/6'],
    ['text regex', { text: { regex: '^crear\\s+\\w+$', flags: 'i' } }, '/0/0/6'],
    ['class', { className: 'android.widget.ImageButton' }, '/0/0/0'],
    ['bounds', { bounds: { x1: 60, y1: 900, x2: 1020, y2: 1040 } }, '/0/0/4'],
    ['AND', { className: BUTTON, text: { contains: 'CONT' } }, '/0/0/5'],
    ['class + instance', { className: BUTTON, instance: 1 }, '/0/0/5'],
  ])('localiza por %s', (_name, selector, path) => {
    expect(unwrap(resolveSelector(screen('login'), selector)).path).toBe(path);
  });

  it('una coincidencia múltiple sin instance es ambigua, nunca la primera', () => {
    expect(resolveSelector(screen('orders'), { text: 'Pedido' })).toEqual({
      ok: false,
      error: {
        code: 'ambiguous_selector',
        message: 'El selector coincide con 2 nodos y no declara instance.',
        details: { matches: 2 },
      },
    });
    expect(unwrap(resolveSelector(screen('orders'), { text: 'Pedido', instance: 1 })).path).toBe('/0/0/1/0');
  });

  it('cero coincidencias, AND contradictorio e instance fuera de rango son not_found', () => {
    for (const selector of [{ text: 'Nada' }, { text: 'Factura', className: BUTTON }, { text: 'Pedido', instance: 2 }]) {
      expect(errorCode(resolveSelector(screen('orders'), selector))).toBe('not_found');
    }
  });

  it('corta una expresión regular con backtracking exponencial', () => {
    const hierarchy = screen('login');
    const root = hierarchy.roots[0];
    if (!root) throw new Error('sin raíz');
    const hostile = { ...hierarchy, roots: [{ ...root, text: `${'a'.repeat(60)}!`, children: [] }] };
    expect(resolveSelector(hostile, { text: { regex: '^(a+)+$' } })).toEqual({
      ok: false,
      error: { code: 'selector_regex_timeout', message: 'La expresión regular superó 250 ms.' },
    });
  });
});

describe('validateSelector', () => {
  it.each<[unknown, string]>([
    [null, 'El selector debe ser un objeto.'],
    [[], 'El selector debe ser un objeto.'],
    [{}, 'El selector no tiene ningún criterio.'],
    [{ instance: 0 }, 'El selector no tiene ningún criterio.'],
    [{ text: 'a', resourceID: 'x' }, 'El selector contiene claves desconocidas.'],
    [{ resourceId: '' }, 'resourceId debe ser una cadena no vacía.'],
    [{ className: 3 }, 'className debe ser una cadena no vacía.'],
    [{ text: '' }, 'text no es un criterio de texto válido.'],
    [{ text: { contains: '' } }, 'text no es un criterio de texto válido.'],
    [{ text: { exact: 'a', contains: 'b' } }, 'text no es un criterio de texto válido.'],
    [{ contentDesc: { regex: '(' } }, 'contentDesc no es un criterio de texto válido.'],
    [{ text: { regex: 'a', flags: 'g' } }, 'text no es un criterio de texto válido.'],
    [{ bounds: { x1: 0, y1: 0, x2: 1 } }, 'bounds debe ser {x1, y1, x2, y2} con enteros.'],
    [{ text: 'a', instance: -1 }, 'instance debe ser un entero mayor o igual a 0.'],
    [{ text: 'a', instance: 1.5 }, 'instance debe ser un entero mayor o igual a 0.'],
  ])('rechaza %j', (selector, message) => {
    expect(validateSelector(selector)).toEqual({ ok: false, error: { code: 'invalid_selector', message } });
  });
});
