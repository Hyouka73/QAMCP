const DAY_MS = 86_400_000;

function pad(value: number, size = 2): string {
  return String(value).padStart(size, '0');
}

/** `null` si los componentes no forman una fecha real (p. ej. 30 de febrero). */
export function toIso(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, withTime = false): string | null {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second);
  const real =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second;
  if (!real) return null;
  const day10 = `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
  return withTime ? `${day10}T${pad(hour)}:${pad(minute)}:${pad(second)}` : day10;
}

/** Serial de Excel → ISO. Contempla el 29/02/1900 ficticio del sistema 1900 y el sistema 1904. */
export function serialToIso(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 0 || serial >= 2_958_466) return null;
  const seconds = Math.round(serial * 86_400);
  let days = Math.floor(seconds / 86_400);
  const time = seconds % 86_400;
  let epoch = Date.UTC(1904, 0, 1);
  if (!date1904) {
    if (days === 60) return null;
    epoch = Date.UTC(1899, 11, 31);
    if (days > 60) days -= 1;
  }
  const iso = new Date(epoch + days * DAY_MS + time * 1000).toISOString();
  return time === 0 ? iso.slice(0, 10) : iso.slice(0, 19);
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?Z?)?$/;

/** Fecha ISO (con hora opcional) → forma canónica; la medianoche exacta se reduce a la fecha. */
export function canonicalIso(text: string): string | null {
  const match = ISO_DATE.exec(text);
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = Array.from(match, (part: string | undefined) => Number(part ?? 0)).slice(1);
  return toIso(year, month, day, hour, minute, second, hour + minute + second > 0);
}

const TOKENS: Readonly<Record<string, string>> = {
  YYYY: '(?<year>\\d{4})',
  MM: '(?<month>\\d{2})',
  DD: '(?<day>\\d{2})',
  HH: '(?<hour>\\d{2})',
  mm: '(?<minute>\\d{2})',
  ss: '(?<second>\\d{2})',
};

export type DateParser = (text: string) => string | null;

/** Formato explícito con los tokens YYYY, MM, DD, HH, mm, ss. `null` si el formato no es válido. */
export function compileDateFormat(format: string): DateParser | null {
  const tokens: readonly string[] = format.match(/YYYY|MM|DD|HH|mm|ss/g) ?? [];
  if (!['YYYY', 'MM', 'DD'].every((token) => tokens.includes(token)) || new Set(tokens).size !== tokens.length) return null;
  const separators = format.replace(/YYYY|MM|DD|HH|mm|ss/g, '');
  if (!/^[-/. :T]*$/.test(separators)) return null;
  const pattern = new RegExp(`^${format.replace(/YYYY|MM|DD|HH|mm|ss|[/.]/g, (part) => TOKENS[part] ?? `\\${part}`)}$`);
  return (text) => {
    const groups = pattern.exec(text)?.groups;
    if (groups === undefined) return null;
    const part = (name: string): number => Number(groups[name] ?? 0);
    const [hour, minute, second] = [part('hour'), part('minute'), part('second')];
    return toIso(part('year'), part('month'), part('day'), hour, minute, second, hour + minute + second > 0);
  };
}

const BUILTIN_DATE_FORMATS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

export function isDateFormat(id: number, code: string | undefined): boolean {
  if (code === undefined) return BUILTIN_DATE_FORMATS.has(id);
  if (code.length > 255) return false; // máximo de Excel; evita regex costosas sobre entradas hostiles
  const section = code
    .replace(/"[^"]*"/g, '')
    .replace(/\\.|_.|\*./g, '')
    .split(';')[0];
  if (/\[(?:h+|m+|s+)\]/i.test(section)) return true;
  const bare = section.replace(/\[[^\]]*\]/g, '');
  return !/general/i.test(bare) && /[ymdhs]/i.test(bare);
}
