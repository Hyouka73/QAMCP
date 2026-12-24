import { fail, ok, type MobileResult } from '../result.js';

export const MAX_INPUT_TEXT_LENGTH = 1_000;

/**
 * `adb shell a b c` une los argumentos con espacios y entrega la línea al `sh` del
 * dispositivo. Entre comillas simples POSIX no hay expansión alguna; la única comilla
 * que puede cerrar el literal es `'`, que se emite como `'\''`.
 */
export function quoteForDeviceShell(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Codifica texto para `input text`, o lo rechaza si no puede teclearse fielmente. */
export function encodeInputText(text: unknown): MobileResult<string> {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_INPUT_TEXT_LENGTH) {
    return fail('invalid_text', `El texto debe tener entre 1 y ${MAX_INPUT_TEXT_LENGTH} caracteres.`);
  }
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit < 0x20 || unit > 0x7e) {
      return fail('text_unrepresentable', '`input text` solo admite ASCII imprimible.', {
        reason: unit < 0x20 || unit === 0x7f ? 'control_character' : 'non_ascii',
        index: i,
      });
    }
  }
  // `input` convierte la secuencia %s en espacio y no ofrece forma de escaparla.
  const literal = text.indexOf('%s');
  if (literal !== -1) {
    return fail('text_unrepresentable', '`input text` convertiría la secuencia literal %s en un espacio.', {
      reason: 'percent_s_sequence',
      index: literal,
    });
  }
  return ok(quoteForDeviceShell(text.replaceAll(' ', '%s')));
}
