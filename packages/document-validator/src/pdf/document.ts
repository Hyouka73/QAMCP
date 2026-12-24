import { COST, hold, tick } from '../core/budget.js';
import { DocumentError, toDocumentError, type DocumentIssue } from '../core/errors.js';
import { NumberMap } from '../core/keys.js';
import type { DocumentLimits } from '../core/limits.js';
import { canonicalText, checkMarks } from '../core/search-text.js';

import { ContentCache, ContentInterpreter, ExtractionBudget, UNDECODED, type PageContent } from './content.js';
import { decodeTextString } from './encodings.js';
import { PdfFile } from './file.js';
import { PdfDict, PdfName, PdfStream, PdfString, type PdfObject } from './lexer.js';

export const METADATA_KEYS = [
  'Title',
  'Author',
  'Subject',
  'Keywords',
  'Creator',
  'Producer',
  'CreationDate',
  'ModDate',
] as const;
export type PdfMetadataKey = (typeof METADATA_KEYS)[number];

export interface PdfPage extends PageContent {
  readonly number: number;
  /** Ningún carácter visible decodificado ni pendiente de decodificar. */
  readonly isTextless: boolean;
  /** Vacía de forma concluyente: ningún operador pinta, no hay anotaciones y todo se interpretó. */
  readonly isBlank: boolean;
}

/** Tamaño inicial del contenido de una página que se une a partir de varios streams. */
const JOINED_BYTES = 1 << 16;
const ANNOTATION_HIDDEN = 1 << 1;
/** El subtipo se copia en la incidencia de cada anotación; los reales no pasan de 15 caracteres. */
const MAX_SUBTYPE = 64;
const ANNOTATION_PRINT = 1 << 2;
const ANNOTATION_NO_VIEW = 1 << 5;
/** Anotaciones que, sin apariencia propia, el visor representa sin texto (borde, trazo o icono). */
const TEXTLESS_ANNOTATIONS = new Set([
  'Link', 'Text', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Line', 'Ink', 'Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Caret', 'FileAttachment',
]);

interface PageNode {
  readonly dict: PdfDict;
  readonly resources: PdfDict | null;
}

/** Página ya interpretada y lo que costó, para las que /Kids repite. */
interface ReadPage {
  readonly resources: PdfDict | null;
  readonly page: PdfPage;
  readonly operators: number;
  readonly characters: number;
  readonly decoded: number;
  readonly bytes: number;
}

/** PDF abierto: estructura validada al construir, contenido de página extraído bajo demanda. */
export class PdfDocument {
  private readonly file: PdfFile;
  private readonly nodes: PageNode[] = [];
  private readonly pages = new NumberMap<PdfPage | DocumentError>();
  private readonly read = new Map<PdfDict, ReadPage>();
  private readonly budget: ExtractionBudget;
  private readonly hiddenGroups: ReadonlySet<PdfDict>;
  private readonly cache = new ContentCache();
  private readonly catalog: PdfDict;
  /** Hojas declaradas por la raíz del árbol en /Count. */
  readonly declaredPageCount: number | null;

  constructor(bytes: Uint8Array, limits: DocumentLimits) {
    this.budget = new ExtractionBudget(limits);
    this.file = PdfFile.open(bytes, limits);
    this.catalog = this.file.dict(this.file.trailer.get('Root')) ?? new PdfDict();
    const root = this.file.dict(this.catalog.get('Pages'));
    if (root === null) throw new DocumentError('PDF_PAGE_TREE_INVALID', 'El catálogo no tiene árbol de páginas');
    this.walk(root, null, new Set(), { visited: 0 });
    const declared = this.file.get(root, 'Count');
    this.declaredPageCount = typeof declared === 'number' ? declared : null;
    this.hiddenGroups = this.readHiddenGroups();
  }

  get pageCount(): number {
    return this.nodes.length;
  }

  private walk(node: PdfDict, inherited: PdfDict | null, ancestors: Set<PdfDict>, progress: { visited: number }): void {
    const { limits } = this.file;
    tick();
    if (ancestors.has(node)) throw new DocumentError('PDF_PAGE_TREE_CYCLE', 'El árbol de páginas contiene un ciclo');
    if (ancestors.size >= limits.maxDepth) {
      throw new DocumentError('LIMIT_DEPTH', `Árbol de páginas con profundidad superior a ${limits.maxDepth}`);
    }
    progress.visited += 1;
    if (progress.visited > limits.maxObjects) {
      throw new DocumentError('LIMIT_OBJECTS', `Árbol de páginas con más de ${limits.maxObjects} nodos`);
    }
    const resources = this.file.dict(node.get('Resources')) ?? inherited;
    const kids = this.file.get(node, 'Kids');
    if (kids === null) {
      if (this.file.isName(node.get('Type'), 'Pages')) throw new DocumentError('PDF_PAGE_TREE_INVALID', 'Nodo /Pages sin /Kids');
      if (this.nodes.length >= limits.maxPages) throw new DocumentError('LIMIT_PAGES', `El PDF tiene más de ${limits.maxPages} páginas`);
      hold(COST.entry);
      this.nodes.push({ dict: node, resources });
      return;
    }
    if (!Array.isArray(kids)) throw new DocumentError('PDF_PAGE_TREE_INVALID', '/Kids no es una lista');
    ancestors.add(node);
    for (const kid of kids) {
      const child = this.file.dict(kid);
      if (child === null) throw new DocumentError('PDF_PAGE_TREE_INVALID', 'Un elemento de /Kids no existe');
      this.walk(child, resources, ancestors, progress);
    }
    ancestors.delete(node);
  }

  private readHiddenGroups(): ReadonlySet<PdfDict> {
    const hidden = new Set<PdfDict>();
    const properties = this.file.dict(this.catalog.get('OCProperties'));
    const config = properties === null ? null : this.file.dict(properties.get('D'));
    if (properties === null || config === null) return hidden;
    const add = (value: PdfObject, include: boolean): void => {
      for (const item of Array.isArray(value) ? value : []) {
        const group = this.file.dict(item);
        if (group === null) continue;
        hold(COST.entry);
        if (include) hidden.add(group);
        else hidden.delete(group);
      }
    };
    if (this.file.isName(config.get('BaseState'), 'OFF')) {
      add(this.file.get(properties, 'OCGs'), true);
      add(this.file.get(config, 'ON'), false);
    }
    add(this.file.get(config, 'OFF'), true);
    return hidden;
  }

  page(number: number): PdfPage {
    const known = this.pages.get(number);
    if (known instanceof DocumentError) throw known;
    if (known !== undefined) return known;
    const node = this.nodes[number - 1];
    if (node === undefined) throw new DocumentError('PDF_PAGE_OUT_OF_RANGE', `La página ${number} no existe`);
    const repeated = this.repeatedPage(node, number);
    if (repeated !== null) return repeated;
    const { operators, characters, decoded } = this.budget;
    const bytes = this.file.budget.consumed;
    const interpreter = new ContentInterpreter(this.file, this.budget, this.hiddenGroups, this.cache);
    let content: PageContent;
    try {
      interpreter.guard(() => this.runContents(interpreter, node));
      interpreter.guard(() => this.runAnnotations(interpreter, node));
      content = interpreter.result();
    } catch (error) {
      const failure = toDocumentError(error);
      hold(COST.failure);
      this.pages.set(number, failure);
      throw failure;
    }
    // Un carácter invisible no es texto: una página escaneada puede llevar solo U+200B.
    const isTextless = !/\S/.test(canonicalText(content.text));
    const isBlank = isTextless && !content.hasMarks && !content.hasImages && content.issues.length === 0 && !this.hasAnnotations(node);
    const page = { ...content, number, isTextless, isBlank };
    this.pages.set(number, page);
    this.read.set(node.dict, {
      resources: node.resources,
      page,
      operators: this.budget.operators - operators,
      characters: this.budget.characters - characters,
      decoded: this.budget.decoded - decoded,
      bytes: this.file.budget.consumed - bytes,
    });
    return page;
  }

  /**
   * El mismo objeto repetido en /Kids da la misma página. No se vuelve a interpretar ni a copiar, pero
   * cuenta contra los límites como si se hiciera: así el resultado no depende de esta memoria.
   */
  private repeatedPage(node: PageNode, number: number): PdfPage | null {
    const known = this.read.get(node.dict);
    if (known === undefined || known.resources !== node.resources) return null;
    this.budget.spend(known.operators);
    this.budget.takeCharacters(known.characters);
    this.budget.takeDecoded(known.decoded);
    this.file.budget.repeat(known.bytes);
    const page = { ...known.page, number };
    this.pages.set(number, page);
    return page;
  }

  private runContents(interpreter: ContentInterpreter, node: PageNode): void {
    const declared = node.dict.get('Contents');
    if (declared === null) return; // página en blanco legítima
    const contents = this.file.resolve(declared);
    const { maxPdfStreamBytes } = this.file.limits;
    const items = Array.isArray(contents) ? contents : [contents];
    let joined = Buffer.alloc(0);
    let size = 0;
    for (const [index, item] of items.entries()) {
      const stream = this.file.resolve(item);
      // La norma equipara la referencia colgante a null, pero la página declara un contenido que el
      // archivo no trae: darla por blanca acreditaría algo que nadie ha visto.
      if (stream === null) throw new DocumentError('PDF_CONTENT_MISSING', '/Contents apunta a un objeto que no existe en el archivo');
      if (!(stream instanceof PdfStream)) throw new DocumentError('PDF_CONTENT_INVALID', '/Contents no es un stream');
      const data = this.file.decodeStream(stream);
      if (items.length === 1) {
        interpreter.run(data, node.resources);
        return;
      }
      const start = size;
      size += data.length + 1;
      if (index > 0 && size > maxPdfStreamBytes) {
        throw new DocumentError('LIMIT_DECOMPRESSED_SIZE', `El contenido de una página excede ${maxPdfStreamBytes} bytes`);
      }
      // Los streams de una página forman un único contenido; el salto evita unir tokens.
      if (size > joined.length) {
        const wider = Buffer.allocUnsafe(Math.max(size, joined.length * 2, JOINED_BYTES));
        joined.copy(wider, 0, 0, start);
        joined = wider;
      }
      joined.set(data, start);
      joined[size - 1] = 10;
    }
    interpreter.run(joined.subarray(0, size), node.resources);
  }

  private hasAnnotations(node: PageNode): boolean {
    const annotations = this.file.get(node.dict, 'Annots');
    return annotations !== null && !(Array.isArray(annotations) && annotations.length === 0);
  }

  /** Los campos de formulario y anotaciones pintan texto fuera de /Contents. */
  private runAnnotations(interpreter: ContentInterpreter, node: PageNode): void {
    const form = this.file.dict(this.catalog.get('AcroForm'));
    if (form !== null && this.file.get(form, 'XFA') !== null) interpreter.notExtracted('un formulario XFA');
    const regenerates = form !== null && this.file.get(form, 'NeedAppearances') === true;
    const declared = node.dict.get('Annots');
    if (declared === null) return;
    const annotations = this.file.resolve(declared);
    if (!Array.isArray(annotations)) {
      interpreter.notExtracted('la lista de anotaciones no existe o no es válida');
      return;
    }
    for (const item of annotations) {
      this.budget.spend(1);
      interpreter.guard(() => {
        const annotation = this.file.dict(item);
        if (annotation === null) interpreter.notExtracted('una anotación que no existe en el archivo');
        else this.runAnnotation(interpreter, annotation, node.resources, regenerates);
      });
    }
  }

  private runAnnotation(interpreter: ContentInterpreter, annotation: PdfDict, resources: PdfDict | null, regenerates: boolean): void {
    const flagsValue = this.file.get(annotation, 'F');
    const flags = typeof flagsValue === 'number' ? flagsValue : 0;
    const printOnly = (flags & ANNOTATION_NO_VIEW) !== 0;
    if ((flags & ANNOTATION_HIDDEN) !== 0 || (printOnly && (flags & ANNOTATION_PRINT) === 0)) return;
    const subtypeValue = this.file.get(annotation, 'Subtype');
    const subtype = subtypeValue instanceof PdfName ? subtypeValue.name.slice(0, MAX_SUBTYPE) : '';
    if (subtype === 'Popup') return; // muestra el /Contents de su anotación padre, que se comprueba en ella
    const isWidget = subtype === 'Widget';
    // En enlaces y campos, /Contents es una descripción alternativa que no se muestra.
    const hasNote = !isWidget && subtype !== 'Link' && (this.hasText(annotation, 'Contents') || this.hasText(annotation, 'RC'));

    const states = this.file.dict(annotation.get('AP'));
    // Una /AP colgante es apariencia declarada y no disponible, no ausencia de apariencia.
    const declared = states === null ? annotation.get('AP') : states.get('N');
    let appearance = this.file.resolve(declared);
    let isBlankState = false;
    if (appearance instanceof PdfDict) {
      const current = this.file.get(annotation, 'AS');
      const state = current instanceof PdfName ? appearance.get(current.name) : null;
      // Un estado sin apariencia no pinta nada, p. ej. una casilla desmarcada.
      isBlankState = current instanceof PdfName && state === null;
      appearance = this.file.resolve(state);
    }
    if (appearance instanceof PdfStream) {
      const rect = this.file.get(annotation, 'Rect');
      const [x, y] = Array.isArray(rect) ? rect.slice(0, 2).map((value) => this.file.resolve(value)) : [];
      const origin = [typeof x === 'number' ? x : 0, typeof y === 'number' ? y : 0];
      interpreter.drawForm(appearance, resources, [1, 0, 0, 1, origin[0], origin[1]], printOnly || interpreter.isHiddenGroup(annotation.get('OC')));
      if (isWidget && regenerates && this.hasTextValue(annotation)) {
        interpreter.notExtracted('un campo cuya apariencia debe regenerar el visor (/NeedAppearances)');
      }
      // En FreeText la apariencia es la propia nota; en las demás, el visor la muestra aparte.
      if (hasNote && subtype !== 'FreeText') interpreter.notExtracted(`la nota de una anotación /${subtype}`);
      return;
    }
    if (isBlankState && !hasNote) return;
    const isTextless = isWidget ? !this.hasTextValue(annotation) && !this.hasCaption(annotation) : !hasNote && TEXTLESS_ANNOTATIONS.has(subtype);
    if (declared === null && (isTextless || (subtype === 'FreeText' && !hasNote))) return;
    throw new DocumentError(
      'PDF_ANNOTATION_WITHOUT_APPEARANCE',
      isWidget
        ? 'Un campo de formulario con texto no tiene apariencia: lo que se muestra depende del visor'
        : `Una anotación /${subtype} no tiene apariencia utilizable: el texto que se muestra depende del visor`,
      'indeterminate',
    );
  }

  private hasText(dict: PdfDict, key: string): boolean {
    const value = this.file.get(dict, key);
    if (!(value instanceof PdfString)) return value !== null;
    this.budget.takeDecoded(value.length); // muchas anotaciones pueden compartir la misma cadena
    return decodeTextString(value.bytes)?.trim() !== '';
  }

  /** Rótulos de un botón: normal, al pasar el cursor y al pulsar. */
  private hasCaption(annotation: PdfDict): boolean {
    const look = this.file.dict(annotation.get('MK'));
    return look !== null && ['CA', 'RC', 'AC'].some((key) => this.hasText(look, key));
  }

  private hasTextValue(annotation: PdfDict): boolean {
    let current: PdfDict | null = annotation;
    for (let depth = 0; current !== null && depth < this.file.limits.maxDepth; depth += 1) {
      const value = this.file.get(current, 'V');
      if (value !== null) return !(value instanceof PdfString) || value.length > 0;
      current = this.file.dict(current.get('Parent'));
    }
    return false;
  }

  /** `null`: la clave no está en /Info y no hay metadatos XMP donde pudiera estar. */
  metadata(key: PdfMetadataKey): string | null {
    const declaredInfo = this.file.trailer.get('Info');
    const info = this.file.dict(declaredInfo);
    const declared = info?.get(key) ?? null;
    const value = this.file.resolve(declared);
    if (value === null) {
      if (declared !== null || (declaredInfo !== null && info === null)) {
        throw new DocumentError('PDF_METADATA_UNDECODABLE', `El metadato ${key} o /Info apunta a un objeto que no existe`, 'indeterminate');
      }
      if (this.catalog.get('Metadata') !== null) {
        throw new DocumentError(
          'PDF_METADATA_ONLY_IN_XMP',
          `El metadato ${key} no está en /Info, pero el PDF tiene metadatos XMP, que no se interpretan`,
          'indeterminate',
        );
      }
      return null;
    }
    const text = value instanceof PdfString ? decodeTextString(value.bytes) : null;
    if (text === null) {
      throw new DocumentError('PDF_METADATA_UNDECODABLE', `El metadato ${key} no se puede decodificar como texto`, 'indeterminate');
    }
    checkMarks(text, this.file.limits, `El metadato ${key}`);
    return text;
  }
}

export interface PdfPageText {
  readonly number: number;
  readonly text: string;
  /** `false` si alguna parte del contenido no se pudo decodificar (marcada con U+FFFD). */
  readonly complete: boolean;
  readonly hasImages: boolean;
  readonly issues: readonly DocumentIssue[];
}

export interface PdfExtraction {
  readonly pageCount: number;
  readonly pages: readonly PdfPageText[];
}

export function extractPages(document: PdfDocument): PdfExtraction {
  const pages = Array.from({ length: document.pageCount }, (_, index): PdfPageText => {
    tick();
    const page = document.page(index + 1);
    return {
      number: page.number,
      text: page.text,
      complete: page.issues.length === 0 && !page.text.includes(UNDECODED),
      hasImages: page.hasImages,
      issues: page.issues,
    };
  });
  return { pageCount: document.pageCount, pages };
}
