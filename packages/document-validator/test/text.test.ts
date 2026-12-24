import { describe, expect, it } from 'vitest';

import { collapseSpaces, findText, isDecimal, toNfc } from '../src/core/text.js';

/** Las versiones por tramos deben dar lo mismo que la operación nativa, también en los bordes de tramo. */
const CHUNK = 65_536;

describe('operaciones de texto por tramos', () => {
  it.each(['e\u0301', 'a\u0316\u0301', '\u1100\u1161\u11A8', 'か\u3099', '\u{1D158}\u{1D165}', '😀', '\u{16D67}\u{16D67}'])('toNfc no parte una secuencia en el borde: %j', (unit) => {
    for (let shift = 0; shift < unit.length + 2; shift += 1) {
      const text = `${'x'.repeat(CHUNK - shift)}${unit.repeat(40)}`;
      expect(toNfc(text) === text.normalize('NFC')).toBe(true);
    }
  });

  it('findText coincide con indexOf, con textos cortos, largos y periódicos', () => {
    const text = `${'ab'.repeat(CHUNK)}c${'ab'.repeat(300)}d`;
    for (const needle of ['c', 'bca', `${'ab'.repeat(200)}c`, `${'ab'.repeat(300)}d`, `${'ab'.repeat(300)}e`, 'zz']) {
      for (const from of [0, 1, CHUNK, 2 * CHUNK + 1]) expect(findText(text, needle, from)).toBe(text.indexOf(needle, from));
    }
  });

  it('collapseSpaces coincide con la regex', () => {
    const text = `  a \u00A0\u3000b\n\nc${' '.repeat(CHUNK)}d\u200Be \t`;
    expect(collapseSpaces(text)).toBe(text.replace(/\s+/g, ' ').trim());
    expect(collapseSpaces(text, false)).toBe(text.replace(/\s+/g, ' '));
  });

  it('isDecimal acepta lo mismo que la gramática', () => {
    const parts = ['', '+', '-', '.', '1', '23', 'e', 'E', 'x'];
    for (const a of parts) for (const b of parts) for (const c of parts) for (const d of parts) {
      const text = a + b + c + d;
      expect([text, isDecimal(text), isDecimal(text, true)]).toEqual([
        text,
        /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text),
        /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text),
      ]);
    }
  });
});
