import { describe, expect, it } from 'vitest';

import { findWholeText, hasWholeText, TEXT_TOO_LONG } from '../actions/index.js';

const DASHES = ['-', '–', '—', '‐', '‑', '‒', '―', '−', '﹣', '－', '⁻', '₋', '➖', '˗'];
const FIGURES = ['100', '100.00', '$100', '$100.00', '1,100.00', '$1,100.00', '$1,100', 'MXN 100.00', '100.00 MXN'];
/** Around each figure: `#` is where it goes. */
const NEGATIVE = ['D#', 'D #', 'D  #', '$D#', '$ D #', 'D$#', 'D $ #', 'MXN D#', 'D MXN #', 'MXND#', '#D', '# D', '#D MXN', '# MXN D', '# MXND', '# $D', '(D) #', '(D)#', '# (D)', '#(D)', '# ( D )', '( D ) #', '[D] #', '# [D]', 'Cargo (D) #', 'Cargo (D): #',
  'Cargo D: #', '# MXN (D)', '(D) $ #', '(D) MXN #', 'D(#)', 'D (#)', '"D" #', '«D» #', '“D” #', 'D: #', 'D+ #', 'D. #', 'D, #', '# .D', '#, D', '#,D', '#.D', 'D\n#', '#\nD', 'D $\n#', 'D MXN\n#', '(D)\n#', '#\n(D)', 'Saldo D\n#', 'D\u200B#', 'D\u00A0#', 'D\u202F$#', 'D\u2066#\u2069', 'D\uFE0F#', 'D·#', 'D*#', 'D|#'];
const WRAPPED = ['(#)', '( # )', '($#)', '(MXN #)', '(#', '#)', '[#]', '{#}', '<#>', '(# MXN)', 'Saldo (#)', 'Saldo: (#).', '(\n#\n)', '(#\n)', '（#）', '〈#〉', '(#) MXN', '((#))', '(#)*'];
const NAMED = ['menos #', 'Menos: #', 'MENOS $ #', 'negativo #', 'Saldo negativo #', 'Saldo negativo: #', 'Saldo negativo de #', '(negativo) #', '# negativo', '# (negativo)', '# MXN negativos', 'neg. #', 'minus #', '# en contra', 'Saldo en contra #', '#\nnegativo', 'Saldo negativo\n#',
  '# CR', '#CR', '# Cr.', '# DB', '# DR', '# (CR)', '# D', '# H', 'CR #', 'Cr. #', 'DB #', '#\nCR', 'CR\n#', '# MXN CR', '# deb.', 'Cred. #', 'Resta: #'];
const SCALE = ['# mil', '#mil', '# MIL', '# miles', '# mil pesos', '# (mil)', '# (miles de pesos)', '#, mil', '# millones', '# de millones', '# pesos en millones', '# MXN miles', '# mdp', '# MDP', '# M', '#M', '# K', '#K', '#k', '# mill.', '# millar', '# billones', '# MM', '# MMDP', '#\nmil', '#\nmil pesos', '#\nmillones', '#\nK',
  'En miles #', 'Miles de pesos #', 'Miles de pesos: #', 'Cifras en miles\n#', 'En millones de pesos: #', 'dos mil #', '2 mil #', '3 millones #', 'mil #', '# %', '#%', '# por ciento', '# porciento', '#\n%', '# ‰', '#\n‰', '# puntos', '# pb', '# × 1000', '# x 1000', '# x10', '#e3', '# * 10', '3 * #', '3 x #', '3×#', '# · 10', '#·10³', '#²', '# ^2', '# thousand', '# million', '# centavos', '# cts', '# ¢', '#¢'];
const PIECE = ['1#', '1,#', '1.#', "1'#", '1’#', '1`#', '1´#', '1ʼ#', "1' #", '1_#', '1,\n#', "1'\n#", '5+#', '5=#', '1:#', '1/#', '1 / #', '…#', '...#', '.#', ',#', '. #', '#1', '#_', '#…', '#...', '# …', '#½', '# ½', '# 1/2', '# y medio', '# y 1/2', '# con 50', '# pesos con 50 centavos', '# con 50/100', '# punto 5', '# y cincuenta centavos', '#/2', '#/100', '# / 2', '#-200', '# - 200', '# – 200', "#'000", '#’000', '#\u00B7000', '#,5', '#,000', '#·5', '#\n.50', '#\n,50',
  '~#', '≈#', '<#', '< #', '>#', '≤ #', '±#', '¬#', '×#', '÷#', '!#', '?#', '/#', '\\#', '^#', '#+', '#*', '#^', '#~', '#\n½', '½\n#', '…\n#', '#\n…', '±\n#', '5$#', '# e 3'];
/** Thousands with a space. With a currency in between, as in «1 $100», they are two figures. */
const SPACED = ['1 #', '1, #', '1\u00A0#', '1\u202F#', '1\u2009#', '12 #', '123 #', '$1 #', 'MXN 1 #', 'Total:1 #', 'Total-1 #', 'A-10 #', '1/1 #', '5-1 #', '1 234 #', '1\n234 #'];
const FOREIGN = ['USD #', 'US #', 'USD$#', 'US$#', 'U$S #', 'U.S. $ #', 'EUR #', '€#', '€ #', '£#', '¥ #', 'CAD #', 'CA$#', 'R$ #', 'R$#', 'COP #', '# USD', '#USD', '# USD.', '# (USD)', '# dólares', '# DLLS', '# dlls.', '# €', '#€', '# EUR', '# euros', '# UDIS', 'UDIS #', 'UDI: #', '# UMA', 'US$\n#', '€\n#', '#\n€', 'USD\n#', '#\nUSD', '# pesos (USD)'];

/** With a figure that already says its currency, saying it twice is odd but it is not another amount. */
const forms = (list: string[], signs = ['']) => FIGURES.flatMap(figure => list.flatMap(form => signs.map(sign => [form.replace(/D/g, sign || 'D').replace('#', () => figure), figure])));
const accepted = (cases: string[][]) => cases.filter(([text, figure]) => text !== figure && hasWholeText(text, figure)).map(([text, figure]) => `«${text}» por «${figure}»`).join('\n');

describe('una cifra rodeada de algo que puede cambiarla no se aprueba', () => {
  it('con cualquier guion o signo menos, en cualquier lado', () => { expect(accepted(forms(NEGATIVE, DASHES))).toBe(''); });
  it('con los miles separados por un espacio', () => { expect(accepted(forms(SPACED).filter(([, figure]) => /^\d/.test(figure)))).toBe(''); });
  it.each(['100 000', '100 000.00', '$100 000', '$100 000.00', '100 5', '$100 50'])('«%s» no es su primera parte', text => { for (const figure of ['100', '$100']) expect(hasWholeText(text, figure)).toBe(false); });
  it.each([['100,000', '100,'], ['100.50', '100.'], ['-100', '#100'], ['1,100', ',100'], ['($100)', '$100)'], ["1'000", "1'"], ['1.5 millones', '1.5'], ['1.100,00', '100,00'], ['100,00', '100'], ['１100', '100'], ['CR-100-2', 'CR-100'], ['A-CR-100', 'CR-100'], ['110:30', '10:30'], ['10:30:15', '10:30'], ['1.5%', '5%']])('«%s» no contiene «%s»', (text, figure) => { expect(hasWholeText(text, figure)).toBe(false); });
  it.each([['entre paréntesis', WRAPPED], ['con la palabra o la clave de un negativo', NAMED], ['en otra escala', SCALE], ['como parte de otra cifra', PIECE], ['en otra moneda', FOREIGN]])('%s', (_name, list) => { expect(accepted(forms(list))).toBe(''); });
});

describe('una cifra con algo inofensivo alrededor sí se aprueba', () => {
  const FINE = ['#', 'Saldo #', 'Saldo: #', 'Saldo:#', 'Saldo total #.', 'Saldo # al día', 'Debe # y paga hoy', '#, vence hoy', 'Pago de # aplicado', 'Saldo (en total) #', '# (en total)', '# | Pagado', 'Folio 20451 #', '30/12/2026 #', '10:30 #', 'Tasa 10% #', '"#"', '«#»', '¿Pagar #?', 'Saldo\n#', '#\nPagado', '#\nPor pagar\n5', '#\n-$20.00', '#\n($20.00)', '#\n$20.00', '#\n200', '-$20.00\n#', '($20.00)\n#', '200\n#', 'Cargo\n-$20.00\nAbono\n#\nCargo\n-$5.00', '#, -$20.00', 'Crédito CR-20451 #', '+#', '* #', '• #', 'Total = #', '20.00 #', '✓\n#', '#\n✓', '•\n#'];
  it('en cada forma', () => { expect(forms(FINE).filter(([text, figure]) => !hasWholeText(text, figure)).map(([text, figure]) => `«${text}» por «${figure}»`)).toEqual([]); });
  it.each(['-$100.00', '($1,100.00)', '100.00-', '(-) $100.00', '$100.00 (-)', '$100 mil', 'US$100', '1 100.00', '100 USD', '$100.00 CR', '−100', '50%', '1.5 millones', '30/12/2026', '10:30', 'CR-20451', '55 1234 5678'])('«%s» escrito igual', figure => {
    for (const text of [figure, `Saldo ${figure}`, `Saldo: ${figure}.`, `Saldo\n${figure}\nPagado`]) expect([text, hasWholeText(text, figure)]).toEqual([text, true]);
  });
});

describe('un fallo claro no es una duda', () => {
  it.each([['-$100', '$100'], ['Saldo -$100', '$100'], ['Saldo: −$ 100.00', '$100.00'], ['-MXN 100', '100'], ['100.00-', '100.00'], ['$100.00-', '$100'], ['Saldo\n-$100\nPagado', '$100'], ['1,100', '100'], ['$1,100.00', '100.00'], ['100.50', '100'], ['$100.50', '$100'], ["1'100", '100'], ['2100', '100'],
    ['1001', '100'], ['100,000', '100,'], ['200', '100'], ['', '100'], ['inactivo', 'activo'], ['Crédito 100x', 'édito 100'], ['(-) $100', '$100'], ['Cargo (-) $1,100.00', '$1,100.00'], ['(-)100', '100'], ['(−) MXN 100', '100'], ['$100 (-)', '$100'], ['$1,100.00 MXN (-)', '$1,100.00'], ['($100.00)', '$100.00'], ['($100.00)', '$100'], ['Saldo ($100)', '100'], ['(100.00)', '100.00'], ['(100.00)', '100'],
    ['$(100)', '100'], ['( MXN 100 )', '100'], ['(100 pesos)', '100'], ['$-100.00', '100.00'], ['MXN -100', '100'], ['MXN-100', '100'], ['$ -100', '100']])('«%s» no es «%s»', (text, figure) => { expect(findWholeText(text, figure)).toBe('no'); });
  it.each([['Créditos (3)', '3'], ['Folio (20451)', '20451'], ['(100%)', '100'], ['(CR 100.00)', '100.00'], ['$50.00 (-) $100', '$100'], ['$100 (-) $50.00', '$100'], ['Abono (-)\n$100', '$100'], ['$100\n(-)', '$100'], ['ZMN-100', '100'], ['$100 mil', '$100'], ['100K', '100'], ['US$100', '$100'], ['1 100', '100'], ['100 %', '100'], ['Saldo - $100', '$100'], ['CR-100', '100'], ['100…', '100'], ['-$100 y $100 mil', '$100'], ['--100', '-100'], ['Saldo negativo: $100', '$100'], ['Total 100x', 'Total 100']])('«%s» deja la duda de si es «%s»', (text, figure) => {
    expect(findWholeText(text, figure)).toBe('doubt');
  });
  it('una vez clara basta, aunque otra sea dudosa', () => { expect(findWholeText('-$100\n$100 mil\nSaldo $100', '$100')).toBe('yes'); });
  it('en un texto largo mira cada cifra, y si es demasiado largo no contesta', () => {
    expect(findWholeText('$100 mil '.repeat(11_000), '$100')).toBe('doubt');
    expect(findWholeText('$100 mil '.repeat(11_000) + '\n$100', '$100')).toBe('yes');
    expect(findWholeText('-' + '$ '.repeat(500) + '100', '100')).toBe('doubt');
    expect(() => findWholeText('$100 ' + ' '.repeat(100_000), '$100')).toThrow(TEXT_TOO_LONG);
  });
});
