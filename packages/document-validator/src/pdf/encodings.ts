/** Tablas de codificación de fuentes simples y de cadenas de texto PDF (ISO 32000-1, anexo D). */

import { tick } from '../core/budget.js';

export type SimpleEncoding = readonly (string | null)[];

function range(from: number, to: number): string[] {
  return Array.from({ length: to - from + 1 }, (_, index) => String.fromCharCode(from + index));
}

function table(entries: Record<number, readonly (string | null)[]>): SimpleEncoding {
  const result: (string | null)[] = new Array<string | null>(256).fill(null);
  for (const [start, chars] of Object.entries(entries)) {
    chars.forEach((char, index) => {
      result[Number(start) + index] = char;
    });
  }
  return result;
}

/** Caracteres separados por espacio; `_` marca una posición sin definir. */
function row(text: string): (string | null)[] {
  return text.split(' ').map((item) => (item === '_' ? null : item));
}

const CP1252_HIGH = row('€ _ ‚ ƒ „ … † ‡ ˆ ‰ Š ‹ Œ _ Ž _ _ ‘ ’ “ ” • – — ˜ ™ š › œ _ ž Ÿ');

export const WIN_ANSI: SimpleEncoding = table({
  0x20: range(0x20, 0x7e),
  0x80: CP1252_HIGH,
  0xa0: [' ', ...range(0xa1, 0xac), '-', ...range(0xae, 0xff)],
});

/** windows-1252 para CSV: a diferencia de WinAnsi conserva NBSP y guion opcional. */
export const CP1252: SimpleEncoding = table({
  0x00: range(0x00, 0x7f),
  0x80: CP1252_HIGH,
  0xa0: range(0xa0, 0xff),
});

export const MAC_ROMAN: SimpleEncoding = table({
  0x20: range(0x20, 0x7e),
  0x80: row('Ä Å Ç É Ñ Ö Ü á à â ä ã å ç é è ê ë í ì î ï ñ ó ò ô ö õ ú ù û ü † ° ¢ £ § • ¶ ß ® © ™ ´ ¨ ≠ Æ Ø ∞ ± ≤ ≥ ¥ µ ∂ ∑ ∏ π ∫ ª º Ω æ ø ¿ ¡ ¬ √ ƒ ≈ ∆ « » …'),
  0xca: [' ', ...row('À Ã Õ Œ œ – — “ ” ‘ ’ ÷ ◊ ÿ Ÿ ⁄ ¤ ‹ › fi fl ‡ · ‚ „ ‰ Â Ê Á Ë È Í Î Ï Ì Ó Ô _ Ò Ú Û Ù ı ˆ ˜ ¯ ˘ ˙ ˚ ¸ ˝ ˛ ˇ')],
});

export const STANDARD: SimpleEncoding = table({
  0x20: range(0x20, 0x7e),
  0x27: ['’'],
  0x60: ['‘'],
  0xa1: row("¡ ¢ £ ⁄ ¥ ƒ § ¤ ' “ « ‹ › fi fl _ – † ‡ · _ ¶ • ‚ „ ” » … ‰ _ ¿ _ ` ´ ˆ ˜ ¯ ˘ ˙ ¨ _ ˚ ¸ _ ˝ ˛ ˇ —"),
  0xe1: row('Æ _ ª _ _ _ _ Ł Ø Œ º _ _ _ _ _ æ _ _ _ ı _ _ ł ø œ ß'),
});

export const PDF_DOC: SimpleEncoding = table({
  0x09: ['\t', '\n'],
  0x0d: ['\r'],
  0x18: row('˘ ˇ ˆ ˙ ˝ ˛ ˚ ˜'),
  0x20: range(0x20, 0x7e),
  0x80: row('• † ‡ … — – ƒ ⁄ ‹ › − ‰ „ “ ” ‘ ’ ‚ ™ fi fl Ł Œ Š Ÿ Ž ı ł œ š ž _ €'),
  0xa1: [...range(0xa1, 0xac), null, ...range(0xae, 0xff)],
});

const ASCII_NAMES =
  'space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde';
const LATIN1_NAMES =
  'exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot softhyphen registered macron degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis';
const OTHER_NAMES =
  'Euro=€ quotesinglbase=‚ florin=ƒ quotedblbase=„ ellipsis=… dagger=† daggerdbl=‡ circumflex=ˆ perthousand=‰ Scaron=Š guilsinglleft=‹ OE=Œ Zcaron=Ž quoteleft=‘ quoteright=’ quotedblleft=“ quotedblright=” bullet=• endash=– emdash=— tilde=˜ trademark=™ scaron=š guilsinglright=› oe=œ zcaron=ž Ydieresis=Ÿ ' +
  'fi=fi fl=fl ff=ff ffi=ffi ffl=ffl fraction=⁄ minus=− dotlessi=ı Lslash=Ł lslash=ł breve=˘ caron=ˇ dotaccent=˙ hungarumlaut=˝ ogonek=˛ ring=˚ ' +
  'notequal=≠ infinity=∞ lessequal=≤ greaterequal=≥ partialdiff=∂ summation=∑ product=∏ pi=π integral=∫ Omega=Ω radical=√ approxequal=≈ Delta=∆ lozenge=◊ ' +
  'Amacron=Ā amacron=ā Abreve=Ă abreve=ă Aogonek=Ą aogonek=ą Cacute=Ć cacute=ć Ccaron=Č ccaron=č Dcaron=Ď dcaron=ď Dcroat=Đ dcroat=đ Emacron=Ē emacron=ē Eogonek=Ę eogonek=ę Ecaron=Ě ecaron=ě Edotaccent=Ė edotaccent=ė Gbreve=Ğ gbreve=ğ Idotaccent=İ Imacron=Ī imacron=ī Iogonek=Į iogonek=į Lcaron=Ľ lcaron=ľ Nacute=Ń nacute=ń Ncaron=Ň ncaron=ň Ohungarumlaut=Ő ohungarumlaut=ő Omacron=Ō omacron=ō Racute=Ŕ racute=ŕ Rcaron=Ř rcaron=ř Sacute=Ś sacute=ś Scedilla=Ş scedilla=ş Tcaron=Ť tcaron=ť Uhungarumlaut=Ű uhungarumlaut=ű Umacron=Ū umacron=ū Uring=Ů uring=ů Zacute=Ź zacute=ź Zdotaccent=Ż zdotaccent=ż ' +
  'Alpha=Α Beta=Β Gamma=Γ Epsilon=Ε Zeta=Ζ Eta=Η Theta=Θ Iota=Ι Kappa=Κ Lambda=Λ Mu=Μ Nu=Ν Xi=Ξ Omicron=Ο Pi=Π Rho=Ρ Sigma=Σ Tau=Τ Upsilon=Υ Phi=Φ Chi=Χ Psi=Ψ alpha=α beta=β gamma=γ delta=δ epsilon=ε zeta=ζ eta=η theta=θ iota=ι kappa=κ lambda=λ nu=ν xi=ξ omicron=ο rho=ρ sigma1=ς sigma=σ tau=τ upsilon=υ phi=φ chi=χ psi=ψ omega=ω ' +
  'arrowleft=← arrowup=↑ arrowright=→ arrowdown=↓ checkmark=✓ numero=№';

const GLYPHS: ReadonlyMap<string, string> = new Map<string, string>([
  ...ASCII_NAMES.split(' ').map((name, index): [string, string] => [name, String.fromCharCode(0x20 + index)]),
  ...LATIN1_NAMES.split(' ').map((name, index): [string, string] => [name, String.fromCharCode(0xa1 + index)]),
  ...OTHER_NAMES.split(' ').map((item): [string, string] => {
    const at = item.indexOf('=');
    return [item.slice(0, at), item.slice(at + 1)];
  }),
  ['nbspace', '\u00a0'],
  ['nonbreakingspace', '\u00a0'],
]);

function fromCodePoint(hex: string): string | null {
  const code = Number.parseInt(hex, 16);
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
  return String.fromCodePoint(code);
}

/** Longitud máxima de un nombre PDF (ISO 32000-1, anexo C), con holgura. */
const MAX_GLYPH_NAME = 255;

/** Nombre de glifo → Unicode según la Adobe Glyph List; `null` si no es deducible. */
export function glyphNameToUnicode(name: string): string | null {
  if (name.length > MAX_GLYPH_NAME) return null;
  const known = GLYPHS.get(name);
  if (known !== undefined) return known;
  const base = name.split('.')[0] ?? '';
  if (base === '') return null;
  let result = '';
  for (const part of base.split('_')) {
    let text = GLYPHS.get(part) ?? null;
    if (text === null) {
      const uni = /^uni((?:[0-9A-F]{4})+)$/.exec(part)?.[1];
      const single = /^u([0-9A-F]{4,6})$/.exec(part)?.[1];
      if (uni !== undefined) {
        const units = (uni.match(/.{4}/g) ?? []).map(fromCodePoint);
        text = units.includes(null) ? null : units.join('');
      } else if (single !== undefined) {
        text = fromCodePoint(single);
      }
    }
    if (text === null) return null;
    result += text;
  }
  return result;
}

const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
  556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** Ancho aproximado para fuentes estándar sin /Widths. Solo influye en la inferencia de espacios. */
export function approximateWidth(char: string, baseFont: string): number {
  if (/courier|mono/i.test(baseFont)) return 600;
  const base = char.normalize('NFD').charCodeAt(0);
  const width = HELVETICA[base - 0x20] ?? 556;
  return /times|serif|roman/i.test(baseFont) ? width * 0.9 : width;
}

export function decodeUtf16Be(bytes: Uint8Array): string | null {
  if (bytes.length % 2 !== 0) return null;
  let text = '';
  for (let i = 0; i < bytes.length; i += 2) text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  return /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text) ? null : text;
}

const PIECE = 4_096;

/** Cadena de texto PDF (metadatos, ActualText): UTF-16BE/LE con BOM, UTF-8 con BOM o PDFDocEncoding. */
export function decodeTextString(bytes: Uint8Array): string | null {
  tick(bytes.length >> 4);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    // Los escapes de idioma (ESC xx ESC) no forman parte del texto.
    // eslint-disable-next-line no-control-regex
    return decodeUtf16Be(bytes.subarray(2))?.replace(/\u001b[^\u001b]*\u001b/g, '') ?? null;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.length % 2 === 0 ? decodeUtf16Be(Uint8Array.from(bytes.subarray(2)).map((_, i, all) => all[i ^ 1])) : null;
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(3));
    } catch {
      return null;
    }
  }
  // Por tramos: una concatenación por carácter retendría un nodo de 32 bytes por cada uno.
  let text = '';
  for (let from = 0; from < bytes.length; from += PIECE) {
    const chars: string[] = [];
    for (const byte of bytes.subarray(from, from + PIECE)) {
      const char = PDF_DOC[byte];
      if (char === null) return null;
      chars.push(char);
    }
    text += chars.join('');
  }
  return text;
}
