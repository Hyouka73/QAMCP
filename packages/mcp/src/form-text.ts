import { redactSensitiveTexts } from '@qap/shared';

const BREAK = /[\n\r\v\f\u0085\u2028\u2029]/u;
/**
 * Los que no se ven, cambian el orden de lo que se lee o parecen un espacio sin serlo, como el relleno coreano o el braille
 * vacío. U+FE0F no cuenta: solo da color a un emoji.
 */
const UNSEEN = /(?!\uFE0F)[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/**
 * Un dato dentro de una pregunta a la persona. Ocupa una sola línea: un salto, o muchos espacios seguidos, podrían pasar
 * por otra línea del formulario. No se quita nada a escondidas: el salto se ve como «⏎» y lo invisible como «�».
 * Los secretos se tapan antes, porque «⏎» separaría la palabra que los delata de su valor.
 */
export const oneLine = (text: string): string => redactSensitiveTexts(text).replace(/[\s\u0085]+/gu, gap =>
  (BREAK.test(gap) ? ' ⏎ ' : gap.length > 2 ? ` (${gap.length} espacios) ` : gap.replace(/\t/g, ' '))).replace(UNSEEN, '\uFFFD').trim();

/** Un texto que puede tener varias líneas: cada una va con sangría, para que no parezca una línea de la pregunta. */
export const indented = (text: string): string => redactSensitiveTexts(text).split('\n').map(line => (line.trim() ? `   ${oneLine(line)}` : '')).join('\n');

/** Última barrera, para el formulario entero: conserva sus líneas y enseña lo que no se ve. */
export const seen = (text: string): string => text.replace(/[\r\v\f\u0085\u2028\u2029]/gu, ' ⏎ ').replace(UNSEEN, char => (char === '\n' || char === '\t' ? char : '\uFFFD'));
