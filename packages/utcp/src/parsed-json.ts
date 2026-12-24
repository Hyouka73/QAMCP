/** JSON interpretado que recuerda cómo se escribieron los números que `number` no representa con fidelidad. */
export interface ParsedJson {
  readonly value: unknown;
  /** Contenedor del valor raíz, bajo la clave `''`. */
  readonly root: object;
  /** Texto original de un número entero fuera del rango seguro o escrito con decimales o exponente. */
  readonly numberText: (holder: object, key: string) => string | undefined;
}

/** Entero que no cabe en `number` sin riesgo: `text` es el valor exacto que envió el destino. */
export interface UnsafeInteger {
  readonly path: string;
  readonly text: string;
}

/** Un entero que `number` puede haber redondeado, o que solo lo parece tras el redondeo (`9007199254740993.5`). */
function losesText(value: number, text: string): boolean {
  return Number.isInteger(value) && !(Number.isSafeInteger(value) && /^-?\d+$/.test(text));
}

/** Null si el texto no es JSON. */
export function parseJson(text: string): ParsedJson | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const texts = new WeakMap<object, Map<string, string>>();
  // La segunda pasada cuesta más y solo hace falta si algún número puede perder precisión.
  if (/\d{16}|\d[.eE][\d+-]/.test(text)) {
    try {
      value = JSON.parse(text, function record(this: object, key: string, item: unknown, context?: { source?: string }): unknown {
        if (typeof item === 'number' && context?.source !== undefined && losesText(item, context.source)) {
          const known = texts.get(this) ?? new Map<string, string>();
          texts.set(this, known.set(key, context.source));
        }
        return item;
      }) as unknown;
    } catch {
      // Anidamiento excesivo para la pasada recursiva: se conserva la primera lectura, sin textos exactos.
    }
  }
  const root = { '': value };
  if (typeof value === 'number' && losesText(value, text.trim())) texts.set(root, new Map([['', text.trim()]]));
  return { value, root, numberText: (holder, key) => texts.get(holder)?.get(key) };
}

/** Valor entero exacto de un número JSON, o null si no es entero. `1.20e1` es 12. */
export function exactInteger(text: string): bigint | null {
  const [, sign = '', whole, fraction = '', exponent = '0'] = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text) ?? [];
  if (whole === undefined) return null;
  const digits = whole + fraction;
  let end = digits.length;
  while (end > 0 && digits[end - 1] === '0') end -= 1;
  if (end === 0) return 0n;
  const scale = Number(exponent) - fraction.length + (digits.length - end);
  if (scale < 0 || scale > 400 || end > 400) return null;
  return BigInt(sign + digits.slice(0, end) + '0'.repeat(scale));
}

/** Enteros cuyo valor entregado como `number` puede no ser el que envió el destino. */
export function findUnsafeIntegers({ value, root, numberText }: ParsedJson): UnsafeInteger[] {
  const found: UnsafeInteger[] = [];
  const pending: { readonly holder: object; readonly key: string; readonly item: unknown; readonly path: string }[] = [{ holder: root, key: '', item: value, path: '#' }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { holder, key, item, path } = next;
    if (typeof item === 'number') {
      const text = Number.isSafeInteger(item) ? undefined : numberText(holder, key);
      if (text !== undefined) found.push({ path, text });
    } else if (typeof item === 'object' && item !== null) {
      for (const [name, child] of Object.entries(item).reverse()) pending.push({ holder: item, key: name, item: child, path: `${path}/${name}` });
    }
  }
  return found;
}
