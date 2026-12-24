import { canonicalText } from '../core/search-text.js';

/** Errores clásicos de Excel en inglés. */
export const FORMULA_ERROR_VALUES = ['#REF!', '#DIV/0!', '#VALUE!', '#NAME?', '#N/A', '#NUM!', '#NULL!'] as const;

/**
 * Formas reconocidas por idioma de la interfaz que exportó el archivo. El XLSX guarda el error en
 * inglés, pero un CSV (o un generador que escribe el texto) lleva la forma localizada. Para otro
 * idioma, añade aquí su lista o pásala en `errorValues` de la aserción.
 */
export const FORMULA_ERRORS_BY_LANGUAGE = {
  en: [
    ...FORMULA_ERROR_VALUES,
    '#SPILL!', '#CALC!', '#FIELD!', '#BLOCKED!', '#CONNECT!', '#BUSY!', '#UNKNOWN!', '#GETTING_DATA',
    '#ERROR!', // Google Sheets
  ],
  es: [
    '#¡REF!', '#¡DIV/0!', '#¡VALOR!', '#¿NOMBRE?', '#N/D', '#¡NUM!', '#¡NULO!',
    '#¡DESBORDAMIENTO!', '#¡CALC!', '#¡CAMPO!', '#¡BLOQUEADO!', '#¡CONECTAR!', '#¡OCUPADO!', '#¡DESCONOCIDO!', '#OBTENIENDO_DATOS',
    // Sin el signo de apertura, como quedan al exportar a una codificación que no lo admite.
    '#VALOR!', '#NOMBRE?', '#NULO!',
  ],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** Ignora los espacios duros y caracteres invisibles que añaden algunas exportaciones. */
export function normalizeErrorText(text: string): string {
  return canonicalText(text).trim().toUpperCase();
}

const KNOWN: ReadonlySet<string> = new Set(Object.values(FORMULA_ERRORS_BY_LANGUAGE).flat().map(normalizeErrorText));
export const MAX_ERROR_LENGTH = 64;
/** Errores numerados de LibreOffice, como `Err:502`. */
const NUMBERED_ERROR = /^ERR:\d{3}$/;

/** El texto completo de la celda es un error de fórmula, en cualquiera de los idiomas conocidos. */
export function isErrorText(text: string, extra: ReadonlySet<string> = new Set()): boolean {
  if (extra.size === 0 && text.length > MAX_ERROR_LENGTH) return false;
  const normalized = normalizeErrorText(text);
  return KNOWN.has(normalized) || NUMBERED_ERROR.test(normalized) || extra.has(normalized);
}
