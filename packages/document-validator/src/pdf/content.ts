import { borrow, COST, hold, release, textCost, tick } from '../core/budget.js';
import { DocumentError, toDocumentError, type DocumentIssue } from '../core/errors.js';
import { textKey } from '../core/keys.js';
import { ParseBudget, type DocumentLimits } from '../core/limits.js';
import { canonicalText, checkMarks, INFERRED_LINE, INFERRED_SPACE, PRIVATE_USE } from '../core/search-text.js';
import { inChunks, toNfc } from '../core/text.js';

import { decodeTextString } from './encodings.js';
import type { PdfFile } from './file.js';
import { brokenFont, loadFont, type FontDecoder, type Glyph } from './font.js';
import { EOF, isWhitespace, Keyword, PdfDict, PdfLexer, PdfName, PdfRef, PdfStream, PdfString, type PdfObject, type Token } from './lexer.js';

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** Hueco horizontal (en em) a partir del cual se infiere un espacio que el PDF no escribe. */
export const SPACE_GAP_EM = 0.15;
/** Desplazamiento perpendicular (en em) a partir del cual se infiere una línea nueva. */
const LINE_SHIFT_EM = 0.5;
/** Avance (en em) por debajo del cual un espacio escrito no se ve. */
const VISIBLE_SPACE_EM = 0.05;
/** Distancia (en em) entre dos pintadas del mismo texto que se ven como una (negrita simulada). */
const OVERPRINT_EM = 0.1;
/** Espacios escritos que se retienen hasta conocer la posición del texto siguiente. */
const MAX_PENDING_BLANKS = 1_000;
/** Marca de texto dibujado pero no decodificable. */
export const UNDECODED = '\uFFFD';
const MAX_STATE_STACK = 10_000;
/** Memoria de un estado gráfico apilado o de un tramo de contenido marcado. */
const STACK_BYTES = 160;
/** Texto mostrado que espera a su EMC, sin contar sus caracteres: el objeto y sus dos matrices. */
const SHOWN_BYTES = 320;
/** Memoria pasajera por byte de una cadena que se muestra: sus glifos (con códigos de tres bytes) y sus textos. */
const SHOWN_BYTE_COST = 40;
const BYTES_PER_OPERATOR = 64;
/** Textos retenidos a la espera del EMC de un tramo con /ActualText. */
const MAX_SPAN_ITEMS = 50_000;
/** Fragmentos que se acumulan antes de compactarlos en una sola cadena. */
const MAX_PENDING_PARTS = 4_096;
/** Texto decodificado por cada carácter extraíble: deja margen a negritas simuladas y capas ocultas. */
const DECODED_PER_CHARACTER = 4;

function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

/** `multiply([1, 0, 0, 1, x, y], m)` sin las operaciones triviales: se ejecuta por cada glifo. */
function translate(m: Matrix, x: number, y: number): Matrix {
  return [m[0], m[1], m[2], m[3], x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
}

interface GraphicsState {
  ctm: Matrix;
  font: FontDecoder | null;
  size: number;
  charSpacing: number;
  wordSpacing: number;
  scale: number;
  leading: number;
  rise: number;
}

interface MarkedContent {
  readonly actualText: string | null;
  readonly hidden: boolean;
}

/** Resultado de un operador que muestra texto, antes de colocarlo en la página. */
interface ShownText {
  readonly text: string;
  readonly undecodedBy: FontDecoder | null;
  readonly hidden: boolean;
  readonly start: Matrix;
  readonly end: Matrix;
  readonly vertical: boolean;
}

/** Tramo con /ActualText: se retiene hasta su EMC para saber si los glifos se bastan solos. */
interface ActualTextSpan {
  readonly depth: number;
  readonly actualText: string;
  readonly shown: ShownText[];
}

interface Pen {
  readonly x: number;
  readonly y: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly size: number;
}

/** Trabajo de extracción acumulado en todo el documento. */
export class ExtractionBudget {
  operators = 0;
  characters = 0;
  /** También lo que no llega a la página: texto repetido, oculto, /ActualText y notas. */
  decoded = 0;

  constructor(private readonly limits: DocumentLimits) {}

  spend(operators: number): void {
    tick(1 + operators);
    this.operators += operators;
    if (this.operators > this.limits.maxContentOperators) {
      throw new DocumentError('LIMIT_CONTENT_OPERATORS', `El contenido excede ${this.limits.maxContentOperators} operadores`);
    }
  }

  checkCharacters(pending: number): void {
    if (this.characters + pending > this.limits.maxTextLength) {
      throw new DocumentError('LIMIT_TEXT_LENGTH', `El texto extraído excede ${this.limits.maxTextLength} caracteres`);
    }
  }

  takeCharacters(length: number): void {
    this.checkCharacters(length);
    this.characters += length;
  }

  /** Cobra texto antes de decodificarlo: el archivo puede reutilizar la misma cadena sin límite. */
  takeDecoded(length: number): void {
    this.decoded += length;
    const maximum = this.limits.maxTextLength * DECODED_PER_CHARACTER;
    if (this.decoded > maximum) {
      throw new DocumentError('LIMIT_TEXT_LENGTH', `El texto decodificado, con el repetido y el oculto, excede ${maximum} caracteres`);
    }
  }
}

/** Contenido que pinta sin formar parte de la secuencia de texto de la página. */
interface AsideContent {
  readonly issues: ReadonlyMap<string, DocumentIssue>;
  readonly hasImages: boolean;
}

/** Lo ya interpretado que comparten todas las páginas. */
export class ContentCache {
  readonly fonts = new Map<PdfDict | null, FontDecoder>();
  /** Por stream y por los recursos con que se interpretó. */
  readonly asides = new Map<PdfStream, Map<PdfDict | null, AsideContent>>();
  /** Lo que dibujan todos los glifos de una fuente Type3, por los recursos con que se interpretó. */
  readonly type3 = new Map<PdfDict, Map<PdfDict | null, AsideContent>>();
  readonly openType3 = new Set<PdfDict>();
  /** Visibilidad de cada grupo del archivo y de cada lista /OCGs, que muchos grupos pueden compartir. */
  readonly hiddenGroups = new Map<PdfDict, boolean>();
  readonly hiddenLists = new Map<PdfObject[], boolean>();
}

export interface PageContent {
  readonly text: string;
  /** Igual que `text`, con los separadores inferidos por posición marcados (INFERRED_*). */
  readonly markedText: string;
  readonly issues: readonly DocumentIssue[];
  readonly hasImages: boolean;
  /** Hay algún operador que pinta algo (texto, trazos, rellenos o imágenes). */
  readonly hasMarks: boolean;
}

const PAINT_OPERATORS = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'sh']);
const NEUTRAL_OPERATORS = new Set([
  'w', 'J', 'j', 'M', 'd', 'ri', 'i', 'm', 'l', 'c', 'v', 'y', 'h', 're', 'n', 'W', 'W*', 'CS', 'cs', 'SC', 'sc',
  'G', 'g', 'RG', 'rg', 'K', 'k', 'd0', 'd1', 'MP', 'DP', 'BX', 'EX', 'Tr',
]);

/** Interpreta los content streams de una página y reconstruye su capa de texto en orden de pintado. */
export class ContentInterpreter {
  private text = '';
  private parts: string[] = [];
  private lastText: string | null = null;
  private readonly issues = new Map<string, DocumentIssue>();
  private readonly activeForms = new Set<PdfStream>();
  private readonly checkedType3 = new Set<PdfDict>();
  /** Contenido aparte cuyas incidencias ya tiene esta página. */
  private readonly merged = new Set<AsideContent>();
  private pen: Pen | null = null;
  private blanks: ShownText[] = [];
  private painted: { readonly text: string; readonly x: number; readonly y: number } | null = null;
  private hasImages = false;
  private hasMarks = false;
  private hiddenForms = 0;
  private state: GraphicsState = {
    ctm: IDENTITY,
    font: null,
    size: 0,
    charSpacing: 0,
    wordSpacing: 0,
    scale: 1,
    leading: 0,
    rise: 0,
  };

  constructor(
    private readonly file: PdfFile,
    private readonly budget: ExtractionBudget,
    private readonly hiddenGroups: ReadonlySet<PdfDict>,
    private readonly cache: ContentCache,
    /**
     * Con valor, este intérprete no extrae: solo comprueba si `aside` (un patrón, una máscara…)
     * dibuja texto, porque no hay forma fiable de situarlo en la secuencia de la página.
     */
    private readonly aside: string | null = null,
    private readonly depth = 0,
  ) {}

  /** Compacta los fragmentos: millones de textos de un carácter ocuparían cien veces su contenido. */
  private flush(): void {
    const added = this.parts.join('');
    hold(2 * added.length);
    this.text += added;
    this.parts = [];
  }

  result(): PageContent {
    this.placeBlanks();
    this.flush();
    // La copia sin marcas; la otra ya se cobró al componerla.
    hold(2 * textCost(0) + 2 * this.text.length);
    // Al transformar por tramos conviven el texto (y las piezas que lo componen), los tramos y su unión.
    const [text, markedText] = borrow(6 * this.text.length, () => {
      checkMarks(this.text, this.file.limits, 'El texto de la página');
      const marked = toNfc(this.text);
      return [toNfc(inChunks(marked, (chunk) => chunk.replaceAll(INFERRED_SPACE, ' ').replaceAll(INFERRED_LINE, '\n'))), marked];
    });
    return {
      text,
      markedText,
      issues: [...this.issues.values()],
      hasImages: this.hasImages,
      hasMarks: this.hasMarks,
    };
  }

  /** Registra una incidencia sin marcar un hueco en el texto. */
  note(issue: DocumentIssue): void {
    this.keepIssue(textKey(`${issue.code}:${issue.reason}`), issue);
  }

  private keepIssue(key: string, issue: DocumentIssue): void {
    tick();
    if (!this.issues.has(key)) hold(COST.issue + textCost(issue.reason.length));
    this.issues.set(key, issue);
  }

  /** Hay texto (o puede haberlo) que se ve en la página y no está en la capa extraída. */
  notExtracted(source: string): void {
    this.note({ code: 'PDF_TEXT_NOT_EXTRACTED', severity: 'indeterminate', reason: `Hay contenido visible cuyo texto no se extrae: ${source}` });
  }

  /** Registra contenido no evaluado y deja su hueco marcado en el texto. */
  gap(issue: DocumentIssue): void {
    this.note(issue);
    this.placeBlanks();
    this.emit(UNDECODED);
  }

  private emit(text: string, separator = this.lastText === null ? '' : INFERRED_LINE): void {
    this.budget.takeCharacters(text.length + separator.length);
    this.parts.push(separator + text);
    this.lastText = text;
    if (this.parts.length >= MAX_PENDING_PARTS) this.flush();
  }

  /** Ejecuta `task`; los fallos de contenido quedan como incidencias, los límites se propagan. */
  guard(task: () => void): void {
    try {
      task();
    } catch (error) {
      const failure = toDocumentError(error);
      if (failure.code.startsWith('LIMIT_')) throw failure;
      this.gap(failure.toIssue());
    }
  }

  // ----------------------------------------------------------- formularios

  drawForm(form: PdfStream, inherited: PdfDict | null, placement: Matrix = IDENTITY, isHidden = false): void {
    if (this.activeForms.has(form)) throw new DocumentError('PDF_FORM_CYCLE', 'Un form XObject se dibuja a sí mismo');
    if (this.depth + this.activeForms.size >= this.file.limits.maxDepth) {
      throw new DocumentError('LIMIT_DEPTH', `Anidamiento de form XObjects superior a ${this.file.limits.maxDepth}`);
    }
    const data = this.file.decodeStream(form);
    const hidden = isHidden || this.isHiddenGroup(form.dict.get('OC'));
    if (form.dict.get('Ref') !== null) this.notExtracted('un XObject que importa la página de otro archivo (/Ref)');
    if (this.file.isName(form.dict.get('Subtype2'), 'PS')) this.notExtracted('un XObject PostScript');
    const saved = this.state;
    this.state = {
      ...saved,
      ctm: multiply(this.matrix(this.file.get(form.dict, 'Matrix')) ?? IDENTITY, multiply(placement, saved.ctm)),
    };
    this.activeForms.add(form);
    if (hidden) this.hiddenForms += 1;
    try {
      this.run(data, this.file.dict(form.dict.get('Resources')) ?? inherited);
    } finally {
      if (hidden) this.hiddenForms -= 1;
      this.activeForms.delete(form);
      this.state = saved;
    }
  }

  /**
   * Interpreta contenido que pinta fuera de la secuencia de texto. Si dibuja texto, la página queda
   * con una incidencia: no se puede afirmar que algo no aparece.
   */
  private readAside(source: string, stream: PdfStream, inherited: PdfDict | null): void {
    this.merge(this.asideContent(source, stream, inherited));
  }

  /** Repetir un patrón no añade incidencias: las suyas se copian una vez por página. */
  private merge(content: AsideContent): void {
    if (this.merged.has(content)) return;
    this.merged.add(content);
    for (const [key, issue] of content.issues) this.keepIssue(key, issue);
    if (content.hasImages) this.hasImages = true;
  }

  private asideContent(source: string, stream: PdfStream, inherited: PdfDict | null): AsideContent {
    const resources = this.file.dict(stream.dict.get('Resources')) ?? inherited;
    let known = this.cache.asides.get(stream);
    if (known === undefined) {
      known = new Map();
      this.cache.asides.set(stream, known);
    }
    let content = known.get(resources);
    if (content === undefined) {
      const cycle: DocumentIssue = { code: 'PDF_FORM_CYCLE', severity: 'error', reason: `Contenido que se pinta a sí mismo: ${source}` };
      known.set(resources, { issues: new Map([['cycle', cycle]]), hasImages: false });
      const reader = new ContentInterpreter(this.file, this.budget, this.hiddenGroups, this.cache, source, this.depth + this.activeForms.size + 1);
      try {
        reader.guard(() => reader.drawForm(stream, inherited));
      } catch (error) {
        known.delete(resources); // un límite no es un ciclo: no debe recordarse como tal
        throw error;
      }
      content = { issues: reader.issues, hasImages: reader.hasImages };
      hold(COST.entry * 2);
      known.set(resources, content);
    }
    return content;
  }

  private readPattern(operand: Token | undefined, resources: PdfDict | null): void {
    if (!(operand instanceof PdfName)) return; // color normal, no un patrón
    const pattern = this.resource(resources, 'Pattern', operand);
    if (pattern instanceof PdfStream) this.readAside('un patrón de mosaico', pattern, resources);
    else if (pattern instanceof PdfDict) this.readSoftMask(this.file.dict(pattern.get('ExtGState')), resources);
    else throw new DocumentError('PDF_RESOURCE_MISSING', 'El contenido usa un patrón inexistente');
  }

  private readSoftMask(state: PdfDict | null, resources: PdfDict | null): void {
    const mask = state === null ? null : this.file.get(state, 'SMask');
    const group = mask instanceof PdfDict ? this.file.get(mask, 'G') : null;
    if (group instanceof PdfStream) this.readAside('una máscara de transparencia (/SMask)', group, resources);
  }

  /** Los glifos Type3 son contenido: pueden dibujar un texto distinto del que declara su codificación. */
  private readType3(font: PdfDict, resources: PdfDict | null): void {
    const own = this.file.dict(font.get('Resources')) ?? resources;
    const { type3, openType3 } = this.cache;
    const known = type3.get(font)?.get(own);
    if (known !== undefined) {
      this.merge(known);
      return;
    }
    const isNested = openType3.has(font);
    openType3.add(font);
    const glyphs = this.file.dict(font.get('CharProcs'));
    this.budget.spend(Math.floor((glyphs?.size ?? 0) / BYTES_PER_OPERATOR));
    const issues = new Map<string, DocumentIssue>();
    const seen = new Set<AsideContent>();
    for (const value of glyphs?.values() ?? []) {
      const glyph = this.file.resolve(value);
      if (!(glyph instanceof PdfStream)) continue;
      const content = this.asideContent('texto dentro de los glifos de una fuente Type3', glyph, own);
      if (seen.has(content)) continue;
      seen.add(content);
      for (const [key, issue] of content.issues) {
        tick();
        if (!issues.has(key)) hold(COST.entry);
        issues.set(key, issue);
      }
    }
    // Sus imágenes son mapas de bits de los propios glifos, no figuras de la página.
    const content: AsideContent = { issues, hasImages: false };
    this.merge(content);
    if (isNested) return; // un glifo que usa su propia fuente: solo es completo el recorrido exterior
    openType3.delete(font);
    const byResources = type3.get(font) ?? new Map<PdfDict | null, AsideContent>();
    hold(COST.entry * 2);
    type3.set(font, byResources.set(own, content));
  }

  matrix(value: PdfObject): Matrix | null {
    if (!Array.isArray(value) || value.length !== 6) return null;
    const items = value.map((item) => this.file.resolve(item));
    if (!items.every((item): item is number => typeof item === 'number')) return null;
    const [a, b, c, d, e, f] = items;
    return [a, b, c, d, e, f];
  }

  private drawXObject(operand: Token | undefined, resources: PdfDict | null): void {
    const object = this.resource(resources, 'XObject', operand);
    if (!(object instanceof PdfStream)) throw new DocumentError('PDF_RESOURCE_MISSING', 'El operador Do usa un XObject inexistente');
    if (this.file.isName(object.dict.get('Subtype'), 'Form')) {
      this.guard(() => this.drawForm(object, resources));
    } else {
      this.hasMarks = true;
      if (this.file.isName(object.dict.get('Subtype'), 'Image')) this.hasImages = true;
      else this.notExtracted('un XObject que no es imagen ni formulario');
    }
  }

  private resource(resources: PdfDict | null, category: string, operand: Token | undefined): PdfObject {
    if (!(operand instanceof PdfName) || resources === null) return null;
    const dict = this.file.dict(resources.get(category));
    return dict === null ? null : this.file.get(dict, operand.name);
  }

  // ----------------------------------------------------- contenido marcado

  isHiddenGroup(object: PdfObject): boolean {
    const group = this.file.dict(object);
    if (group === null) return false;
    const known = this.cache.hiddenGroups.get(group) ?? this.resolveHidden(group);
    if (!this.cache.hiddenGroups.has(group)) {
      hold(COST.entry);
      this.cache.hiddenGroups.set(group, known);
    }
    return known;
  }

  private resolveHidden(group: PdfDict): boolean {
    // Una expresión de visibilidad o una política "apagado" no se evalúan: su texto no se da por visible.
    if (this.file.get(group, 'VE') !== null) return true;
    if (this.file.isName(group.get('P'), 'AllOff') || this.file.isName(group.get('P'), 'AnyOff')) return true;
    if (this.hiddenGroups.size === 0) return false;
    if (this.hiddenGroups.has(group)) return true;
    const members = this.file.get(group, 'OCGs');
    if (members === null) return false;
    const isHidden = (item: PdfObject): boolean => {
      const member = this.file.dict(item);
      return member !== null && this.hiddenGroups.has(member);
    };
    if (!Array.isArray(members)) return isHidden(members);
    const known = this.cache.hiddenLists.get(members) ?? members.some(isHidden);
    if (group.get('OCGs') instanceof PdfRef) this.cache.hiddenLists.set(members, known);
    return known;
  }

  private markedContent(operands: readonly Token[], resources: PdfDict | null): MarkedContent {
    const [tag, value] = operands;
    const properties = value instanceof PdfDict ? value : this.file.dict(this.resource(resources, 'Properties', value));
    const isOptional = tag instanceof PdfName && tag.name === 'OC';
    const actual = properties === null || isOptional ? null : this.file.get(properties, 'ActualText');
    let actualText: string | null = null;
    if (actual instanceof PdfString) {
      this.budget.takeDecoded(actual.length);
      actualText = decodeTextString(actual.bytes);
      checkMarks(actualText ?? '', this.file.limits, 'Un /ActualText');
    }
    return {
      actualText,
      // Un diccionario escrito en el propio contenido es nuevo en cada uso: recordarlo solo ocuparía memoria.
      hidden: isOptional && properties !== null && (value instanceof PdfDict ? this.resolveHidden(properties) : this.isHiddenGroup(properties)),
    };
  }

  // ------------------------------------------------------------ intérprete

  run(data: Uint8Array, resources: PdfDict | null): void {
    const stack: GraphicsState[] = [];
    const marked: MarkedContent[] = [];
    // Formularios anidados pueden dejar cada uno su pila sin cerrar: se devuelve todo al terminar.
    let held = 0;
    const retain = (bytes: number): void => {
      if (bytes > 0) hold(bytes);
      else release(-bytes);
      held += bytes;
    };
    try {
      this.interpret(data, resources, stack, marked, retain);
    } finally {
      release(held);
    }
  }

  private interpret(data: Uint8Array, resources: PdfDict | null, stack: GraphicsState[], marked: MarkedContent[], retain: (bytes: number) => void): void {
    // Releer un formulario enorme cuesta aunque tenga un solo operador.
    this.budget.spend(Math.floor(data.length / BYTES_PER_OPERATOR));
    const operandBudget = ParseBudget.forOperands(this.file.limits);
    const lexer = new PdfLexer(data, 0, this.file.limits.maxDepth, false, operandBudget);
    let operands: Token[] = [];
    let textMatrix: Matrix = IDENTITY;
    let lineMatrix: Matrix = IDENTITY;
    let compatibility = 0;
    let hiddenMarks = 0;
    let span: ActualTextSpan | null = null;
    let spanBytes = 0;
    const closeSpan = (): void => {
      if (span !== null) this.commitSpan(span);
      span = null;
      retain(-spanBytes);
      spanBytes = 0;
    };
    const markBytes = (content: MarkedContent): number => STACK_BYTES + textCost(content.actualText?.length ?? 0);

    const pushMark = (content: MarkedContent): void => {
      if (marked.length >= MAX_STATE_STACK) throw new DocumentError('LIMIT_DEPTH', 'Anidamiento de contenido marcado excesivo');
      retain(markBytes(content));
      marked.push(content);
      if (content.hidden) hiddenMarks += 1;
    };
    const closeMark = (): void => {
      const content = marked.pop();
      if (content === undefined) return;
      retain(-markBytes(content));
      if (content.hidden) hiddenMarks -= 1;
    };
    const invalid = (reason: string): DocumentError => new DocumentError('PDF_CONTENT_INVALID', reason);
    const numbers = (count: number, operator: string): number[] => {
      const values = operands.slice(-count);
      if (values.length !== count || !values.every((value): value is number => typeof value === 'number')) {
        throw invalid(`Operandos inválidos para el operador ${operator}`);
      }
      return values;
    };
    const moveLine = (x: number, y: number): void => {
      lineMatrix = translate(lineMatrix, x, y);
      textMatrix = lineMatrix;
    };
    const advance = (amount: number): void => {
      const vertical = this.state.font?.vertical === true;
      textMatrix = vertical ? translate(textMatrix, 0, -amount) : translate(textMatrix, amount * this.state.scale, 0);
    };
    const show = (value: Token | undefined, operator: string): void => {
      if (!(value instanceof PdfString)) throw invalid(`Operandos inválidos para el operador ${operator}`);
      if (value.length === 0) return;
      if (this.aside !== null) this.notExtracted(this.aside);
      else borrow(SHOWN_BYTE_COST * value.length, () => showText(value));
    };
    const showText = (value: PdfString): void => {
      const state = this.state;
      const font = state.font ?? brokenFont('ninguna', 'Se dibuja texto sin haber seleccionado una fuente (Tf)');
      const start = multiply([state.scale * state.size, 0, 0, state.size, 0, state.rise], multiply(textMatrix, state.ctm));
      // Una lista y no una concatenación por glifo, que retendría un nodo de 32 bytes por carácter.
      let pieces: string[] = [];
      let length = 0;
      let undecoded = false;
      let runStart = start;
      let isBlank: boolean | null = null;
      this.hasMarks = true;
      const position = (): Matrix => multiply([state.scale * state.size, 0, 0, state.size, 0, state.rise], multiply(textMatrix, state.ctm));
      const closeRun = (): void => {
        const end = position();
        const text = pieces.join('');
        tick(1 + (pieces.length >> 3));
        const shown: ShownText = {
          text,
          undecodedBy: undecoded ? font : null,
          hidden: this.hiddenForms > 0 || hiddenMarks > 0,
          start: runStart,
          end,
          vertical: font.vertical,
        };
        if (span === null) this.commit(shown);
        else {
          if (span.shown.length >= MAX_SPAN_ITEMS) throw new DocumentError('LIMIT_CONTENT_OPERATORS', `Un tramo con /ActualText excede ${MAX_SPAN_ITEMS} textos`);
          const bytes = SHOWN_BYTES + textCost(text.length);
          retain(bytes);
          spanBytes += bytes;
          span.shown.push(shown);
        }
        [pieces, length, undecoded, runStart] = [[], 0, false, end];
      };
      const glyphs = font.decode(value.bytes);
      const isSpace = (glyph: Glyph | undefined): boolean => glyph !== undefined && glyph.text !== null && /^\s+$/.test(glyph.text);
      let first = 0;
      while (isSpace(glyphs[first])) first += 1;
      let last = glyphs.length;
      while (last > first && isSpace(glyphs[last - 1])) last -= 1;
      // Los espacios de los extremos van aparte: el texto vecino puede pintarse encima de ellos.
      for (const [index, glyph] of glyphs.entries()) {
        const edge = index < first || index >= last;
        if (isBlank !== null && edge !== isBlank) closeRun();
        isBlank = edge;
        const amount = glyph.advance * state.size + state.charSpacing + (glyph.isWordSpace ? state.wordSpacing : 0);
        const isUnseen = !edge && isSpace(glyph) && amount < VISIBLE_SPACE_EM * state.size;
        const piece = isUnseen ? INFERRED_SPACE : (glyph.text ?? UNDECODED);
        tick(2 + (piece.length >> 4));
        pieces.push(piece);
        length += piece.length;
        this.budget.checkCharacters(length);
        this.budget.takeDecoded(glyph.text?.length ?? 1);
        undecoded ||= glyph.text === null;
        advance(amount);
      }
      closeRun();
    };

    for (;;) {
      const token = lexer.next();
      if (token === EOF) {
        closeSpan();
        return;
      }
      if (!(token instanceof Keyword)) {
        operands.push(token);
        if (operands.length > 10_000) throw invalid('Demasiados operandos sin operador');
        continue;
      }
      // Un array de un millón de elementos cuesta como un millón de operadores.
      this.budget.spend(1 + operandBudget.reset());
      const operator = token.value;
      switch (operator) {
        case 'q':
          if (stack.length >= MAX_STATE_STACK) throw new DocumentError('LIMIT_DEPTH', 'Pila de estados gráficos excesiva');
          retain(STACK_BYTES);
          stack.push({ ...this.state });
          break;
        case 'Q':
          if (stack.length > 0) retain(-STACK_BYTES);
          this.state = stack.pop() ?? this.state;
          break;
        case 'cm': {
          const matrix = this.matrix(numbers(6, operator)) ?? IDENTITY;
          this.state.ctm = multiply(matrix, this.state.ctm);
          break;
        }
        case 'gs': {
          const state = this.file.dict(this.resource(resources, 'ExtGState', operands[0]));
          const font = state === null ? null : this.file.get(state, 'Font');
          if (Array.isArray(font)) this.selectFont(font[0] ?? null, font[1] ?? null, resources);
          this.guard(() => this.readSoftMask(state, resources));
          break;
        }
        case 'SCN':
        case 'scn': {
          const pattern = operands.at(-1);
          this.guard(() => this.readPattern(pattern, resources));
          break;
        }
        case 'BT':
          textMatrix = IDENTITY;
          lineMatrix = IDENTITY;
          break;
        case 'ET':
          break;
        case 'Tf':
          this.selectFont(this.resource(resources, 'Font', operands[0]), numbers(1, operator)[0], resources);
          break;
        case 'Tc':
          [this.state.charSpacing] = numbers(1, operator);
          break;
        case 'Tw':
          [this.state.wordSpacing] = numbers(1, operator);
          break;
        case 'Tz':
          this.state.scale = numbers(1, operator)[0] / 100;
          break;
        case 'TL':
          [this.state.leading] = numbers(1, operator);
          break;
        case 'Ts':
          [this.state.rise] = numbers(1, operator);
          break;
        case 'Td': {
          const [x, y] = numbers(2, operator);
          moveLine(x, y);
          break;
        }
        case 'TD': {
          const [x, y] = numbers(2, operator);
          this.state.leading = -y;
          moveLine(x, y);
          break;
        }
        case 'Tm':
          lineMatrix = this.matrix(numbers(6, operator)) ?? IDENTITY;
          textMatrix = lineMatrix;
          break;
        case 'T*':
          moveLine(0, -this.state.leading);
          break;
        case 'Tj':
          show(operands.at(-1), operator);
          break;
        case "'":
          moveLine(0, -this.state.leading);
          show(operands.at(-1), operator);
          break;
        case '"': {
          const [word, char] = operands.slice(-3);
          if (typeof word !== 'number' || typeof char !== 'number') throw invalid('Operandos inválidos para el operador "');
          this.state.wordSpacing = word;
          this.state.charSpacing = char;
          moveLine(0, -this.state.leading);
          show(operands.at(-1), operator);
          break;
        }
        case 'TJ': {
          const items = operands.at(-1);
          if (!Array.isArray(items)) throw invalid('Operandos inválidos para el operador TJ');
          for (const item of items) {
            if (typeof item === 'number') advance((-item / 1000) * this.state.size);
            else show(item, operator);
          }
          break;
        }
        case 'Do':
          this.drawXObject(operands.at(-1), resources);
          break;
        case 'BI':
          this.skipInlineImage(lexer);
          break;
        case 'BMC':
          pushMark({ actualText: null, hidden: false });
          break;
        case 'BDC': {
          const content = this.markedContent(operands.slice(-2), resources);
          pushMark(content);
          if (content.actualText !== null) span ??= { depth: marked.length, actualText: content.actualText, shown: [] };
          break;
        }
        case 'EMC':
          if (span?.depth === marked.length) closeSpan();
          closeMark();
          break;
        default:
          if (PAINT_OPERATORS.has(operator)) this.hasMarks = true;
          else if (operator === 'BX') compatibility += 1;
          else if (operator === 'EX') compatibility -= 1;
          else if (!NEUTRAL_OPERATORS.has(operator) && compatibility <= 0) {
            throw invalid(`Operador de contenido desconocido "${operator.slice(0, 32)}"`);
          }
      }
      operands = [];
    }
  }

  /**
   * Los glifos mandan sobre /ActualText, porque son lo que se ve; ActualText solo suple un tramo
   * cuyos glifos no se pueden decodificar.
   */
  private commitSpan(span: ActualTextSpan): void {
    const first = span.shown[0];
    const last = span.shown.at(-1);
    if (first === undefined || last === undefined) return;
    // Chrome escribe U+200B y U+00AD como un espacio que tapa el texto siguiente: si el hueco se ve,
    // se infiere por posición.
    if (span.actualText !== '' && canonicalText(span.actualText) === '' && span.shown.every((item) => !item.hidden && /^\s*$/.test(item.text))) return;
    if (span.actualText !== '' && span.shown.some((item) => item.undecodedBy !== null || PRIVATE_USE.test(item.text))) {
      this.commit({
        ...first,
        text: span.actualText.replace(/[\uFDD0-\uFDEF]/g, UNDECODED),
        undecodedBy: null,
        hidden: span.shown.some((item) => item.hidden),
        end: last.end,
      });
      return;
    }
    for (const item of span.shown) this.commit(item);
  }

  private commit(shown: ShownText): void {
    if (shown.hidden) {
      this.keepIssue('hidden', {
        code: 'PDF_OPTIONAL_CONTENT_HIDDEN',
        severity: 'indeterminate',
        reason: 'La página tiene texto que no se muestra por defecto (capa opcional o anotación solo imprimible)',
      });
    } else if (shown.undecodedBy !== null) {
      this.keepIssue(`font:${shown.undecodedBy.name}`, {
        code: 'PDF_FONT_UNDECODABLE',
        severity: 'indeterminate',
        reason: shown.undecodedBy.undecodableReason,
      });
    } else if (PRIVATE_USE.test(shown.text)) {
      this.keepIssue('private-use', {
        code: 'PDF_FONT_UNDECODABLE',
        severity: 'indeterminate',
        reason: 'La página tiene caracteres de uso privado: el archivo no indica qué texto representan sus glifos',
      });
    }
    this.place(shown.hidden ? { ...shown, text: UNDECODED } : shown);
  }

  private selectFont(object: PdfObject, size: PdfObject, resources: PdfDict | null): void {
    const font = this.file.dict(object);
    const known = this.cache.fonts.get(font) ?? loadFont(this.file, font);
    this.cache.fonts.set(font, known);
    if (font !== null && this.file.isName(font.get('Subtype'), 'Type3') && !this.checkedType3.has(font)) {
      this.checkedType3.add(font);
      this.guard(() => this.readType3(font, resources));
    }
    this.state.font = known;
    this.state.size = typeof size === 'number' ? size : 0;
  }

  private skipInlineImage(lexer: PdfLexer): void {
    for (;;) {
      const token = lexer.next();
      if (token === EOF) throw new DocumentError('PDF_CONTENT_INVALID', 'Imagen en línea sin cerrar');
      if (token instanceof Keyword && token.value === 'ID') break;
    }
    const { bytes } = lexer;
    for (let at = lexer.pos + 1; at + 1 < bytes.length; at += 1) {
      if (bytes[at] !== 0x45 || bytes[at + 1] !== 0x49 || !isWhitespace(bytes[at - 1])) continue;
      const tail = bytes.subarray(at + 2, at + 12);
      // "EI" puede aparecer dentro de los datos: lo que sigue debe parecer contenido, no binario.
      const plausible = (tail.length === 0 || isWhitespace(tail[0])) && tail.every((code) => isWhitespace(code) || (code > 32 && code < 127));
      if (!plausible) continue;
      tick((at - lexer.pos) >> 4);
      lexer.pos = at + 2;
      this.hasImages = true;
      this.hasMarks = true;
      return;
    }
    tick(bytes.length >> 4);
    throw new DocumentError('PDF_CONTENT_INVALID', 'Imagen en línea sin cerrar');
  }

  // --------------------------------------------------- colocación del texto

  private place(shown: ShownText): void {
    if (shown.text !== '' && /^\s+$/.test(shown.text)) {
      if (this.blanks.length >= MAX_PENDING_BLANKS) this.placeBlanks();
      this.blanks.push(shown);
      return;
    }
    // Un espacio sobre el que se pinta el texto siguiente no se ve: queda como inferido.
    if (this.blanks.length > 0 && shown.text !== '' && this.pen !== null && this.separatorBefore(shown, this.pen) === '') {
      this.blanks = [];
      this.placeNow(shown, INFERRED_SPACE);
      return;
    }
    this.placeBlanks();
    this.placeNow(shown);
  }

  private placeBlanks(): void {
    const { blanks } = this;
    this.blanks = [];
    for (const blank of blanks) this.placeNow(blank);
  }

  private separatorBefore({ start, end, vertical }: ShownText, pen: Pen): string {
    const next = penAfter(start, end, vertical);
    const [dx, dy] = [start[4] - pen.x, start[5] - pen.y];
    const along = dx * pen.dirX + dy * pen.dirY;
    const across = Math.abs(dx * pen.dirY - dy * pen.dirX);
    const reference = Math.max(next.size, pen.size);
    const turned = pen.dirX * next.dirX + pen.dirY * next.dirY < 0.9;
    if (turned || across > LINE_SHIFT_EM * reference) return INFERRED_LINE;
    return along > SPACE_GAP_EM * reference || along < -LINE_SHIFT_EM * reference ? INFERRED_SPACE : '';
  }

  private placeNow(shown: ShownText, forced?: string): void {
    const { text, start, end, vertical } = shown;
    const next = penAfter(start, end, vertical);
    if (text === '') {
      this.pen = next;
      return;
    }
    const near = (x: number, y: number): boolean => Math.hypot(start[4] - x, start[5] - y) < OVERPRINT_EM * next.size;
    const repeated = this.painted?.text === text && near(this.painted.x, this.painted.y) && !near(end[4], end[5]);
    this.painted = { text, x: start[4], y: start[5] };
    if (repeated && !text.includes(UNDECODED)) {
      this.pen = next;
      return;
    }
    let separator = forced ?? (this.pen !== null ? this.separatorBefore(shown, this.pen) : this.lastText !== null ? INFERRED_LINE : '');
    if (separator === INFERRED_SPACE && (/\s$/.test(this.lastText ?? '') || /^\s/.test(text))) separator = '';
    this.emit(text, separator);
    this.pen = next;
  }
}

function penAfter(start: Matrix, end: Matrix, vertical: boolean): Pen {
  const [axisX, axisY] = vertical ? [-start[2], -start[3]] : [start[0], start[1]];
  const length = Math.hypot(axisX, axisY) || 1;
  const size = (vertical ? Math.hypot(start[0], start[1]) : Math.hypot(start[2], start[3])) || 1e-6;
  return { x: end[4], y: end[5], dirX: axisX / length, dirY: axisY / length, size };
}
