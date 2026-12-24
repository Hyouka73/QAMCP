import { borrow, hold, release, textCost, tick } from '../core/budget.js';
import type { DocumentCode } from '../core/codes.js';
import { DocumentError, type DocumentIssue } from '../core/errors.js';
import { notPass, pass, type Outcome } from '../core/evidence.js';
import { Fields, withinBounds, type Bounds } from '../core/fields.js';
import type { DocumentLimits } from '../core/limits.js';
import { matchRegex, type RegexMatch, type RegexSpec } from '../core/regex.js';
import {
  alternativeTexts,
  canonicalPattern,
  checkMarks,
  hasRightToLeft,
  LooseText,
  OriginalText,
  READING_COPIES,
  searchForm,
  type TextForm,
} from '../core/search-text.js';
import { collapseSpaces, findText } from '../core/text.js';
import type { JsonValue } from '../core/verdict.js';

import { UNDECODED } from './content.js';
import { METADATA_KEYS, type PdfDocument, type PdfMetadataKey, type PdfPage } from './document.js';

interface AssertionBase {
  readonly id?: string;
}
interface TextOptions {
  /** Página (desde 1). Sin ella, el ámbito es el documento completo. */
  readonly page?: number;
  /** Colapsa espacios y saltos de línea en un espacio. Por defecto `true`. */
  readonly normalizeWhitespace?: boolean;
  readonly caseInsensitive?: boolean;
}

export type PdfAssertion = AssertionBase &
  (
    | ({ readonly type: 'pdf.textContains'; readonly text: string } & TextOptions)
    | ({
        readonly type: 'pdf.textAbsent';
        readonly text: string;
        /** Exige INDETERMINATE si el ámbito tiene imágenes, que podrían contener texto. */
        readonly strictImages?: boolean;
      } & TextOptions)
    | ({ readonly type: 'pdf.textOrder'; readonly texts: readonly string[] } & TextOptions)
    | { readonly type: 'pdf.textMatches'; readonly pattern: string; readonly flags?: string; readonly page?: number }
    | { readonly type: 'pdf.pageCount'; readonly equals?: number; readonly min?: number; readonly max?: number }
    | {
        readonly type: 'pdf.metadata';
        readonly key: PdfMetadataKey;
        /** Exactamente una de: `equals`, `pattern` o `present`. */
        readonly equals?: string;
        readonly pattern?: string;
        readonly flags?: string;
        readonly present?: boolean;
      }
  );

const TEXT_KEYS = ['id', 'type', 'page', 'normalizeWhitespace', 'caseInsensitive'];

interface Scope {
  readonly page: number | null;
  readonly pages: readonly PdfPage[];
}

/** Fija el ámbito y extrae todas sus páginas; `null` si la página pedida no existe. */
function readScope(document: PdfDocument, fields: Fields): Scope | null {
  const page = fields.optionalInteger('page', 1) ?? null;
  if (page !== null) return page > document.pageCount ? null : { page, pages: [document.page(page)] };
  return { page, pages: Array.from({ length: document.pageCount }, (_, index) => document.page(index + 1)) };
}

/** Forma de una regex: se conservan los saltos y las mayúsculas, que el patrón puede usar. */
const REGEX_FORM: TextForm = { collapse: false, lower: false };
const MAX_FRAGMENT = 200;

function readForm(fields: Fields): TextForm {
  return { collapse: fields.boolean('normalizeWhitespace', true), lower: fields.boolean('caseInsensitive', false) };
}

function readNeedle(fields: Fields, key: string, value: string, form: TextForm, limits: DocumentLimits): string {
  if (/[\uFDD0-\uFDEF\uFFFD]/.test(value)) throw fields.fail(key, 'no puede contener U+FFFD ni códigos que no son caracteres');
  checkMarks(value, limits, key);
  const needle = searchForm(value, form);
  if (needle === '') throw fields.fail(key, 'queda vacío tras normalizar espacios');
  return needle;
}

interface PageStart {
  readonly at: number;
  readonly length: number;
  readonly page: PdfPage;
  /** Se calculan solo si hay que describir un hallazgo, una vez por página. */
  isPlain?: boolean;
  original?: OriginalText;
}

/** Texto del ámbito en forma de búsqueda, con la posición donde empieza cada página. */
class ScopeText {
  readonly text: string;
  readonly bytes: number;
  private readonly starts: PageStart[] = [];

  constructor(pages: readonly PdfPage[], private readonly form: TextForm) {
    const parts: string[] = [];
    let length = 0;
    this.bytes = pages.reduce((sum, page) => sum + 2 * textCost(page.text.length), 0);
    hold(this.bytes);
    for (const page of pages) {
      tick();
      const content = searchForm(page.text, form);
      if (content === '') continue;
      if (length > 0) {
        parts.push(form.collapse ? ' ' : '\n');
        length += 1;
      }
      this.starts.push({ at: length, length: content.length, page });
      parts.push(content);
      length += content.length;
    }
    this.text = parts.join('');
  }

  dispose(): void {
    release(this.bytes);
  }

  private startAt(offset: number): PageStart | undefined {
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle].at <= offset) low = middle;
      else high = middle - 1;
    }
    return this.starts[low];
  }

  pageAt(offset: number): number {
    return this.startAt(offset)?.page.number ?? 1;
  }

  /** Lo que el PDF contiene en el tramo encontrado, si difiere de la forma comparada en algo más que espacios. */
  difference(at: number, length: number): { readonly match: string; readonly original: string } | null {
    const start = this.startAt(at);
    if (start === undefined) return null;
    const { text } = start.page;
    start.isPlain ??= this.form.collapse && !this.form.lower && this.text.slice(start.at, start.at + start.length) === collapse(text);
    if (start.isPlain) return null;
    const match = this.text.slice(at, at + Math.min(length, MAX_FRAGMENT));
    start.original ??= new OriginalText(text, this.form);
    const inPage = this.text.slice(at, Math.min(at + match.length, start.at + start.length));
    const original = start.original.fragment(inPage, at - start.at, at - start.at + match.length);
    const plain = this.form.collapse ? collapse(original) : original;
    return (this.form.lower ? plain.toLowerCase() : plain) === match ? null : { match, original };
  }
}

function collapse(text: string): string {
  return collapseSpaces(text);
}

/** Ámbitos preparados que se recuerdan: las aserciones de una llamada suelen compartir el documento completo. */
const MAX_PREPARED = 2;

/** Texto de los ámbitos ya preparados, para no repetir la normalización en cada aserción. */
export class PreparedTexts {
  private readonly scopes = new Map<string, ScopeText>();
  private readonly loose = new Map<string, LooseText>();

  private static get<T extends { dispose(): void }>(known: Map<string, T>, key: string, build: () => T): T {
    let value = known.get(key);
    if (value === undefined) {
      if (known.size >= MAX_PREPARED) {
        for (const [oldest, item] of known) {
          item.dispose();
          known.delete(oldest);
          break;
        }
      }
      value = build();
      known.set(key, value);
    }
    return value;
  }

  scope(scope: Scope, form: TextForm): ScopeText {
    return PreparedTexts.get(this.scopes, `${scope.page}:${form.collapse}:${form.lower}`, () => new ScopeText(scope.pages, form));
  }

  looseText(scope: Scope, form: TextForm): LooseText {
    return PreparedTexts.get(this.loose, `${scope.page}:${form.lower}`, () => new LooseText(markedText(scope), form.lower));
  }
}

/** Lo que comparten las aserciones de una llamada. */
export interface PdfContext {
  readonly document: PdfDocument;
  readonly limits: DocumentLimits;
  readonly texts: PreparedTexts;
}

function markedText(scope: Scope): string {
  return scope.pages.map((page) => page.markedText).join('\n');
}

function pageList(pages: readonly PdfPage[]): string {
  const numbers = pages.map((page) => page.number);
  return numbers.length > 20 ? `${numbers.slice(0, 20).join(', ')}… (${numbers.length})` : numbers.join(', ');
}

/** Contenido del ámbito que impide concluir algo a partir de lo que NO se encontró. */
function blockingIssue(scope: Scope): Blocked | null {
  // El primer error, o la primera incidencia si no hay ninguno.
  let worst: { readonly page: number; readonly issue: DocumentIssue } | null = null;
  for (const page of scope.pages) {
    tick(1 + page.issues.length);
    const issue: DocumentIssue | undefined = page.issues.find((item) => item.severity === 'error') ?? (worst === null ? page.issues[0] : undefined);
    if (issue !== undefined) worst = { page: page.number, issue };
    if (issue?.severity === 'error') break;
  }
  if (worst !== null) {
    return {
      verdict: worst.issue.severity === 'error' ? 'ERROR' : 'INDETERMINATE',
      code: worst.issue.code,
      reason: `Página ${worst.page}: ${worst.issue.reason}`,
    };
  }
  const lost = scope.pages.find((page) => page.text.includes(UNDECODED));
  return lost === undefined
    ? null
    : { verdict: 'INDETERMINATE', code: 'PDF_FONT_UNDECODABLE', reason: `Página ${lost.number}: texto no decodificable` };
}

function textless(pages: readonly PdfPage[]): Blocked | null {
  if (pages.length === 0) return null; // ninguna página afectada
  return {
    verdict: 'INDETERMINATE',
    code: 'PDF_PAGE_WITHOUT_TEXT',
    reason: `Sin capa de texto en: página ${pageList(pages)}. Puede ser una imagen escaneada; no se aplica OCR`,
  };
}

type Blocked = { readonly verdict: 'ERROR' | 'INDETERMINATE'; readonly code: DocumentCode; readonly reason: string };

/** Sin páginas no se ha evaluado nada: ni la presencia ni la ausencia de un texto son concluyentes. */
function emptyScope(scope: Scope): Blocked | null {
  if (scope.pages.length > 0) return null;
  return { verdict: 'INDETERMINATE', code: 'SCOPE_EMPTY', reason: 'El documento no tiene páginas: no hay nada que evaluar' };
}

function searched(scope: Scope): { readonly [key: string]: JsonValue } {
  return { found: false, pagesSearched: scope.pages.length };
}

function outOfRange(verdict: 'FAIL' | 'INDETERMINATE', document: PdfDocument, fields: Fields, expected: JsonValue): Outcome {
  const page = Number(fields.raw('page'));
  return notPass(
    verdict,
    'PDF_PAGE_OUT_OF_RANGE',
    `La página ${page} no existe: el documento tiene ${document.pageCount}`,
    expected,
    { pageCount: document.pageCount },
    { page },
  );
}

/**
 * Bloqueos para afirmar "no aparece" en una búsqueda positiva. Una página realmente en blanco
 * (sin ninguna operación de pintado) sí es concluyente: demuestra que el texto no se imprimió.
 */
function blocksNotFound(scope: Scope): Blocked | null {
  return emptyScope(scope) ?? blockingIssue(scope) ?? textless(scope.pages.filter((page) => page.isTextless && page.hasMarks));
}

/** El PDF admite una lectura en la que el texto aparece donde no está literalmente. `exists`: está en otra parte. */
function ambiguous(texts: PreparedTexts, scope: Scope, form: TextForm, needle: string, exists = false): (Blocked & { readonly possible?: JsonValue }) | null {
  const reading = texts.looseText(scope, form).possibleReading(needle, form.collapse, exists);
  if (reading !== null) {
    const possible = reading.text.slice(0, MAX_FRAGMENT);
    return reading.byPosition
      ? {
          verdict: 'INDETERMINATE',
          code: 'PDF_TEXT_SEGMENTATION_AMBIGUOUS',
          reason: 'El texto solo aparece si se ignoran espacios o saltos inferidos por la posición de los glifos, o guiones de corte',
          possible,
        }
      : { verdict: 'INDETERMINATE', code: 'PDF_TEXT_READING_AMBIGUOUS', reason: 'El texto solo aparece si se unen acentos dibujados aparte de su letra', possible };
  }
  return exists ? null : visualOrder(needle, scope.pages.map((page) => page.markedText));
}

function visualOrder(wanted: string, texts: readonly string[]): Blocked | null {
  if (!hasRightToLeft(wanted) || !texts.some(hasRightToLeft)) return null;
  return {
    verdict: 'INDETERMINATE',
    code: 'PDF_TEXT_READING_AMBIGUOUS',
    reason: 'El texto se escribe de derecha a izquierda y el PDF puede guardarlo en orden visual: no encontrarlo no es concluyente',
  };
}

/** Páginas cuya falta de texto impide acreditar una ausencia. Una en blanco solo es concluyente si otra tiene texto. */
function notProvenEmpty(pages: readonly PdfPage[]): readonly PdfPage[] {
  const textlessPages = pages.filter((page) => page.isTextless);
  return textlessPages.length === pages.length ? textlessPages : textlessPages.filter((page) => !page.isBlank);
}

function withPossible(actual: { readonly [key: string]: JsonValue }, blocked: Blocked & { readonly possible?: JsonValue }): JsonValue {
  return blocked.possible === undefined ? actual : { ...actual, possibleMatch: blocked.possible };
}

/** Forma comparada del texto buscado, si no es la que escribió quien define la aserción. */
function comparedAs(text: string, needle: string, form: TextForm): Readonly<Record<string, string>> {
  const plain = form.collapse ? collapse(text) : text;
  return (form.lower ? plain.toLowerCase() : plain) === needle ? {} : { comparedAs: needle };
}

function textContains({ document, limits, texts }: PdfContext, definition: unknown): Outcome {
  const fields = new Fields(definition, [...TEXT_KEYS, 'text']);
  const form = readForm(fields);
  const text = fields.string('text');
  const needle = readNeedle(fields, 'text', text, form, limits);
  const scope = readScope(document, fields);
  if (scope === null) return outOfRange('FAIL', document, fields, text);
  const content = texts.scope(scope, form);
  const at = findText(content.text, needle);
  const compared = comparedAs(text, needle, form);
  if (at >= 0) return pass(text, { found: true, ...compared, ...content.difference(at, needle.length) }, { page: content.pageAt(at) });
  const location = { page: scope.page };
  const blocked = blocksNotFound(scope) ?? ambiguous(texts, scope, form, needle);
  const actual = { ...searched(scope), ...compared };
  if (blocked !== null) return notPass(blocked.verdict, blocked.code, blocked.reason, text, withPossible(actual, blocked), location);
  return notPass('FAIL', 'TEXT_NOT_FOUND', 'El texto esperado no aparece en la capa de texto', text, actual, location);
}

function textAbsent({ document, limits, texts }: PdfContext, definition: unknown): Outcome {
  const fields = new Fields(definition, [...TEXT_KEYS, 'text', 'strictImages']);
  const form = readForm(fields);
  const strictImages = fields.boolean('strictImages', false);
  const text = fields.string('text');
  const needle = readNeedle(fields, 'text', text, form, limits);
  const expected = { absent: text };
  const scope = readScope(document, fields);
  if (scope === null) return outOfRange('INDETERMINATE', document, fields, expected);
  const content = texts.scope(scope, form);
  const at = findText(content.text, needle);
  const compared = comparedAs(text, needle, form);
  if (at >= 0) {
    const found = { found: true, ...compared, ...content.difference(at, needle.length) };
    return notPass('FAIL', 'TEXT_FORBIDDEN_FOUND', 'El texto prohibido aparece en el documento', expected, found, { page: content.pageAt(at) });
  }
  const withImages = scope.pages.filter((page) => page.hasImages);
  const blocked: (Blocked & { readonly possible?: JsonValue }) | null =
    emptyScope(scope) ??
    blockingIssue(scope) ??
    textless(notProvenEmpty(scope.pages)) ??
    ambiguous(texts, scope, form, needle) ??
    (strictImages && withImages.length > 0
      ? {
          verdict: 'INDETERMINATE' as const,
          code: 'PDF_PAGE_HAS_IMAGES' as const,
          reason: `Hay imágenes que podrían contener texto en: página ${pageList(withImages)}`,
        }
      : null);
  const blankPages = scope.pages.filter((page) => page.isBlank).length;
  const actual = { ...searched(scope), pagesWithImages: withImages.length, ...(blankPages === 0 ? {} : { blankPages }), ...compared };
  if (blocked !== null) return notPass(blocked.verdict, blocked.code, blocked.reason, expected, withPossible(actual, blocked), { page: scope.page });
  return pass(expected, actual, { page: scope.page });
}

function textOrder({ document, limits, texts: prepared }: PdfContext, definition: unknown): Outcome {
  const fields = new Fields(definition, [...TEXT_KEYS, 'texts']);
  const form = readForm(fields);
  const texts = fields.strings('texts', 2);
  const needles = texts.map((text, index) => readNeedle(fields, `texts[${index}]`, text, form, limits));
  const scope = readScope(document, fields);
  if (scope === null) return outOfRange('FAIL', document, fields, texts);
  const content = prepared.scope(scope, form);
  const pages: number[] = [];
  const differences: JsonValue[] = [];
  let cursor = 0;
  for (const [index, needle] of needles.entries()) {
    const at = findText(content.text, needle, cursor);
    if (at >= 0) {
      pages.push(content.pageAt(at));
      const difference = content.difference(at, needle.length);
      if (difference !== null) differences.push({ ...difference });
      cursor = at + needle.length;
      continue;
    }
    const exists = findText(content.text, needle) >= 0;
    const actual = { matchedInOrder: index, firstOutOfOrder: texts[index], existsElsewhere: exists, ...comparedAs(texts[index], needle, form) };
    const location = { page: scope.page };
    const blocked = blocksNotFound(scope) ?? ambiguous(prepared, scope, form, needle, exists);
    if (blocked !== null) return notPass(blocked.verdict, blocked.code, blocked.reason, texts, withPossible(actual, blocked), location);
    const reason = exists
      ? `"${texts[index]}" aparece, pero no después de "${texts[index - 1] ?? ''}"`
      : `"${texts[index]}" no aparece en la capa de texto`;
    return notPass('FAIL', exists ? 'TEXT_ORDER_MISMATCH' : 'TEXT_NOT_FOUND', reason, texts, actual, location);
  }
  return pass(texts, { matchedInOrder: needles.length, ...(differences.length === 0 ? {} : { differences }) }, { pages });
}

function regexExpectation(spec: RegexSpec): JsonValue {
  return { pattern: spec.pattern, flags: spec.flags };
}

function textMatches({ document, limits, texts }: PdfContext, definition: unknown): Outcome {
  const fields = new Fields(definition, ['id', 'type', 'page', 'pattern', 'flags']);
  const spec = fields.regex(limits);
  const expected = regexExpectation(spec);
  const scope = readScope(document, fields);
  if (scope === null) return outOfRange('FAIL', document, fields, expected);
  const stop = (reason: Blocked): Outcome => notPass(reason.verdict, reason.code, reason.reason, expected, null, { page: scope.page });
  // Un patrón puede depender de lo que falta (p. ej. una negación): sin texto completo no se decide.
  const blocked = blocksNotFound(scope) ?? (scope.pages.every((page) => page.isTextless) ? textless(scope.pages) : null);
  if (blocked !== null) return stop(blocked);
  const content = texts.scope(scope, REGEX_FORM);
  const { pattern, partial } = canonicalPattern(spec.pattern, spec.flags.includes('u'));
  const canonical: RegexSpec = { pattern, flags: spec.flags };
  const run = (text: string): RegexMatch | null => matchRegex(canonical, [text], limits)[0] ?? null;
  const match = run(content.text);
  // Coincidir con la cadena vacía, o mediante una negación, es afirmar una ausencia: se exige lo mismo que a pdf.textAbsent.
  const claimsAbsence = match !== null && (match.length === 0 || /\(\?<?!/.test(pattern));
  if (claimsAbsence) {
    const unproven = textless(notProvenEmpty(scope.pages));
    if (unproven !== null) return stop(unproven);
  }
  // Si un "^(?!…)" no se cumple es porque lo negado está a la vista: eso es concluyente.
  const isPureNegation = /^\^?\(\?!(?:[^()\\]|\\.)*\)(?:\[\\s\\S\]\*|\.\*)?\$?$/s.test(pattern);
  if (claimsAbsence || (match === null && !isPureNegation)) {
    const doubt = regexDoubt(scope, content.text, partial, spec.pattern, (text) => (run(text) !== null) !== (match !== null));
    if (doubt !== null) return stop(doubt);
  }
  const compared: Readonly<Record<string, string>> = pattern === spec.pattern.normalize('NFC') ? {} : { comparedAs: pattern };
  if (match === null) {
    return notPass('FAIL', 'REGEX_NOT_MATCHED', 'La capa de texto no cumple el patrón', expected, { ...searched(scope), ...compared }, { page: scope.page });
  }
  const difference = content.difference(match.index, match.length);
  const value = content.text.slice(match.index, match.index + Math.min(match.length, MAX_FRAGMENT));
  const original: Readonly<Record<string, string>> = difference === null ? {} : { original: difference.original };
  return pass(expected, { found: true, match: value, ...original, ...compared }, { page: content.pageAt(match.index) });
}

/** Motivo por el que otra lectura posible del mismo PDF cambiaría el resultado de la regex. */
function regexDoubt(scope: Scope, text: string, partial: boolean, pattern: string, changes: (text: string) => boolean): Blocked | null {
  const doubt = borrow(READING_COPIES * textCost(text.length), (): Blocked | null => {
    const tried = new Set([text]);
    for (const reading of alternativeTexts(markedText(scope))) {
      if (tried.has(reading.text)) continue;
      tried.add(reading.text);
      if (!changes(reading.text)) continue;
      return reading.byPosition
        ? {
            verdict: 'INDETERMINATE',
            code: 'PDF_TEXT_SEGMENTATION_AMBIGUOUS',
            reason: 'El resultado de la regex cambia si se ignoran espacios o saltos inferidos por la posición, o guiones de corte',
          }
        : { verdict: 'INDETERMINATE', code: 'PDF_TEXT_READING_AMBIGUOUS', reason: 'El resultado de la regex cambia si se unen acentos dibujados aparte de su letra' };
    }
    return null;
  });
  if (doubt !== null) return doubt;
  if (partial && changes(scope.pages.map((page) => page.text).join('\n'))) {
    return {
      verdict: 'INDETERMINATE',
      code: 'PDF_TEXT_READING_AMBIGUOUS',
      reason: 'Una clase de caracteres del patrón usa caracteres que la forma de búsqueda sustituye (ligaduras, espacios especiales…)',
    };
  }
  return visualOrder(pattern, [text]);
}

function boundsExpectation(bounds: Bounds): JsonValue {
  return { ...bounds };
}

function pageCount({ document }: PdfContext, definition: unknown): Outcome {
  const fields = new Fields(definition, ['id', 'type', 'equals', 'min', 'max']);
  const bounds = fields.bounds('equals', 'min', 'max');
  if (bounds === undefined) throw fields.fail('equals', 'o min/max es obligatorio');
  const expected = boundsExpectation(bounds);
  const actual = document.pageCount;
  if (document.declaredPageCount !== actual) {
    return notPass(
      'INDETERMINATE',
      'PDF_PAGE_COUNT_INCONSISTENT',
      `El árbol contiene ${actual} páginas, pero /Count declara ${document.declaredPageCount ?? 'un valor inválido'}`,
      expected,
      actual,
    );
  }
  if (withinBounds(actual, bounds)) return pass(expected, actual);
  return notPass('FAIL', 'PAGE_COUNT_MISMATCH', `El documento tiene ${actual} páginas`, expected, actual);
}

function metadata({ document, limits }: PdfContext, definition: unknown): Outcome {
  const fields = new Fields(definition, ['id', 'type', 'key', 'equals', 'pattern', 'flags', 'present']);
  const key = fields.oneOf('key', METADATA_KEYS);
  if (['equals', 'pattern', 'present'].filter((name) => fields.has(name)).length !== 1) {
    throw new DocumentError('ASSERTION_INVALID', 'pdf.metadata exige exactamente una de: equals, pattern, present');
  }
  if (fields.has('flags') && !fields.has('pattern')) throw fields.fail('flags', 'solo se admite junto a pattern');
  const location = { metadata: key };
  if (fields.has('present')) {
    const present = fields.boolean('present', true);
    const actual = document.metadata(key);
    if ((actual !== null) === present) return pass({ present }, actual, location);
    return present
      ? notPass('FAIL', 'METADATA_MISSING', `El metadato ${key} no está en /Info`, { present }, actual, location)
      : notPass('FAIL', 'METADATA_UNEXPECTED', `El metadato ${key} no debería existir`, { present }, actual, location);
  }
  const spec = fields.has('pattern') ? fields.regex(limits) : null;
  const equals = fields.raw('equals');
  if (spec === null && typeof equals !== 'string') throw fields.fail('equals', 'debe ser una cadena');
  const expected = spec === null ? String(equals) : regexExpectation(spec);
  const actual = document.metadata(key);
  if (actual === null) return notPass('FAIL', 'METADATA_MISSING', `El metadato ${key} no está en /Info`, expected, null, location);
  const matches = spec === null ? actual === equals : matchRegex(spec, [actual], limits)[0] !== null;
  if (matches) return pass(expected, actual, location);
  return notPass('FAIL', 'METADATA_MISMATCH', `El metadato ${key} no cumple lo esperado`, expected, actual, location);
}

export function evaluatePdfAssertion(context: PdfContext, definition: unknown, type: string): Outcome {
  switch (type) {
    case 'pdf.textContains':
      return textContains(context, definition);
    case 'pdf.textAbsent':
      return textAbsent(context, definition);
    case 'pdf.textOrder':
      return textOrder(context, definition);
    case 'pdf.textMatches':
      return textMatches(context, definition);
    case 'pdf.pageCount':
      return pageCount(context, definition);
    case 'pdf.metadata':
      return metadata(context, definition);
    default:
      throw new DocumentError('ASSERTION_INVALID', `Tipo de aserción no admitido para PDF: ${type}`);
  }
}
