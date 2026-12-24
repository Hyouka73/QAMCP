import { posix } from 'node:path';

import { borrow, COST, hold, textCost, tick } from '../core/budget.js';
import { DocumentError } from '../core/errors.js';
import { NumberSet, textKey, valueKey } from '../core/keys.js';
import type { DocumentLimits } from '../core/limits.js';
import { checkMarks } from '../core/search-text.js';
import { appendPiece, isDecimal, isDigits, keepText, TextBuilder } from '../core/text.js';

import { isErrorText } from './formula-errors.js';
import { canonicalIso, isDateFormat, serialToIso } from './dates.js';
import { CELL_BYTES, cellRef, GridSheet, MAX_COLUMNS, MAX_ROWS, parseCellRef, type Cell, type Sheet, type Workbook } from './model.js';
import { parseXml, type XmlHandler } from './xml.js';
import { ZipArchive } from './zip.js';

function invalid(reason: string): DocumentError {
  return new DocumentError('XLSX_INVALID', reason);
}

/** Longitud máxima del destino de una relación: el nombre de una parte del paquete no se acerca. */
const MAX_TARGET = 4_096;
/** Máximo de formatos de Excel (65 490), con holgura. */
const MAX_STYLES = 100_000;
/** Hojas que no son de cálculo pero sí tienen celdas con fórmulas, que aquí no se leen. */
const MACRO_SHEETS = ['xlMacrosheet', 'xlIntlMacrosheet'];

/** ST_Xstring: `_x000D_` representa un carácter; `_x005F_` escapa el guion bajo. */
function unescapeString(text: string): string {
  let next = text.indexOf('_x');
  if (next < 0) return text;
  const out = new TextBuilder();
  let at = 0;
  for (; next >= 0; next = text.indexOf('_x', next)) {
    tick();
    const hex = text.slice(next + 2, next + 6);
    if (text[next + 6] !== '_' || !/^[0-9A-Fa-f]{4}$/.test(hex)) {
      next += 1;
      continue;
    }
    out.push(text.slice(at, next));
    out.push(String.fromCharCode(Number.parseInt(hex, 16)));
    next += 7;
    at = next;
  }
  out.push(text.slice(at));
  return out.toString();
}

/** Sin `xml:space="preserve"`, los espacios de los extremos no son significativos. */
function trimUnlessPreserved(text: string, preserve: boolean): string {
  if (preserve) return text;
  const isSpace = (at: number): boolean => ' \t\n'.includes(text.charAt(at));
  let [start, end] = [0, text.length];
  while (start < end && isSpace(start)) start += 1;
  while (end > start && isSpace(end - 1)) end -= 1;
  return text.slice(start, end);
}

export interface XlsxOptions {
  /**
   * Con `fullCalcOnLoad` el libro declara que sus valores en caché deben recalcularse, y algunos
   * generadores escriben 0 en todos. Por defecto esas celdas son INDETERMINATE; `true` las acepta.
   */
  readonly trustStaleFormulaCache?: boolean;
}

export interface ResolvedXlsxOptions {
  readonly trustStaleFormulaCache: boolean;
}

export function resolveXlsxOptions(options: XlsxOptions | undefined): ResolvedXlsxOptions {
  for (const key of Object.keys(options ?? {})) {
    if (key !== 'trustStaleFormulaCache') throw new DocumentError('OPTIONS_INVALID', `Opción XLSX desconocida: ${key}`);
  }
  const { trustStaleFormulaCache = false } = options ?? {};
  if (typeof trustStaleFormulaCache !== 'boolean') throw new DocumentError('OPTIONS_INVALID', 'trustStaleFormulaCache debe ser booleano');
  return { trustStaleFormulaCache };
}

interface Relationship {
  readonly type: string;
  readonly target: string;
}

interface SharedContext {
  readonly strings: readonly string[];
  readonly dateStyles: readonly boolean[];
  readonly date1904: boolean;
  readonly recalculates: boolean;
}

interface CellDraft {
  row: number;
  column: number;
  type: string;
  style: number;
  formula: string | null;
  value: string | null;
  inline: string | null;
}

class XlsxReader {
  private readonly zip: ZipArchive;
  private cellCount = 0;

  constructor(
    bytes: Uint8Array,
    private readonly limits: DocumentLimits,
    private readonly options: ResolvedXlsxOptions,
  ) {
    this.zip = new ZipArchive(bytes, limits);
  }

  read(): Workbook {
    if (!this.zip.has('[Content_Types].xml')) {
      throw new DocumentError('SPREADSHEET_FORMAT_UNSUPPORTED', 'El ZIP no es un paquete OOXML (falta [Content_Types].xml)');
    }
    const root = [...this.relationships('').values()].find((item) => item.type === 'officeDocument');
    if (root === undefined) throw new DocumentError('XLSX_PART_MISSING', 'El paquete no declara un documento principal');
    if (root.target.toLowerCase().endsWith('.bin')) {
      throw new DocumentError('XLSB_UNSUPPORTED', 'Formato no soportado: libro binario .xlsb');
    }
    const relationships = this.relationships(root.target);
    const declared: { name: string; state: string; relation: string }[] = [];
    let isWorkbook = false;
    let date1904 = false;
    let recalculates = false;
    this.parse(root.target, {
      open: (name, attributes) => {
        const flag = (key: string): boolean => ['1', 'true'].includes(attributes.get(key) ?? '');
        if (name === 'workbook') isWorkbook = true;
        else if (name === 'workbookPr') date1904 = flag('date1904');
        else if (name === 'calcPr') recalculates = flag('fullCalcOnLoad') && !this.options.trustStaleFormulaCache;
        else if (name === 'sheet') {
          this.checkCount(declared.length + 1, this.limits.maxZipEntries, 'hojas');
          declared.push({
            name: keepText(unescapeString(attributes.get('name') ?? '')),
            state: keepText(attributes.get('state') ?? 'visible'),
            relation: keepText(attributes.prefixed('id') ?? ''),
          });
        }
      },
    });
    if (!isWorkbook) {
      throw new DocumentError('SPREADSHEET_FORMAT_UNSUPPORTED', 'El documento principal del paquete no es un libro de Excel');
    }
    if (declared.length === 0) throw invalid('El libro no declara ninguna hoja');
    const partOf = (type: string): string | undefined => [...relationships.values()].find((item) => item.type === type)?.target;
    const context: SharedContext = {
      strings: this.sharedStrings(partOf('sharedStrings')),
      dateStyles: this.dateStyles(partOf('styles')),
      date1904,
      recalculates,
    };
    const names = new Set<string>();
    const sheets = declared.map(({ name, state, relation }): Sheet => {
      tick(1 + (name.length >> 4));
      hold(COST.entry + textCost(name.length));
      checkMarks(name, this.limits, 'El nombre de una hoja');
      const key = textKey(name.toLowerCase());
      if (name === '' || names.has(key)) throw invalid(`Nombre de hoja vacío o repetido: "${name}"`);
      names.add(key);
      if (state !== 'visible' && state !== 'hidden' && state !== 'veryHidden') throw invalid(`Estado de hoja inválido: ${state}`);
      const target = relationships.get(textKey(relation));
      if (target === undefined) throw new DocumentError('XLSX_PART_MISSING', `La hoja "${name}" no tiene relación con ninguna parte`);
      if (target.type !== 'worksheet') return new GridSheet(name, state, false, [], undefined, MACRO_SHEETS.includes(target.type));
      return new GridSheet(name, state, true, this.worksheet(target.target, name, context));
    });
    return { format: 'xlsx', sheets, issues: [] };
  }

  private checkString(length: number): void {
    if (length > this.limits.maxStringLength) {
      throw new DocumentError('LIMIT_STRING_LENGTH', `Una cadena del libro excede el límite de ${this.limits.maxStringLength} caracteres`);
    }
  }

  private checkCount(count: number, maximum: number, what: string): void {
    if (count > maximum) throw new DocumentError('LIMIT_ITEMS', `El libro declara más de ${maximum} ${what}`);
  }

  private parse(part: string, handler: XmlHandler): void {
    try {
      const bytes = this.zip.read(part);
      borrow(bytes.length, () => parseXml(bytes, handler, this.limits));
    } catch (error) {
      if (error instanceof DocumentError && error.code === 'XML_MALFORMED') {
        throw new DocumentError(error.code, `${part}: ${error.message}`);
      }
      throw error;
    }
  }

  /** Relaciones de una parte (`''` = el paquete), con destinos absolutos dentro del ZIP. */
  private relationships(part: string): Map<string, Relationship> {
    const folder = part === '' ? '' : posix.dirname(part);
    const source = part === '' ? '_rels/.rels' : posix.join(folder, '_rels', `${posix.basename(part)}.rels`);
    const result = new Map<string, Relationship>();
    this.parse(source, {
      open: (name, attributes) => {
        if (name !== 'Relationship' || attributes.get('TargetMode') === 'External') return;
        this.checkCount(result.size + 1, this.limits.maxZipEntries, 'relaciones');
        const target = attributes.get('Target') ?? '';
        const type = attributes.get('Type') ?? '';
        // Resolver una ruta con miles de ".." es cuadrático.
        if (target.length > MAX_TARGET) throw new DocumentError('LIMIT_STRING_LENGTH', `El destino de una relación excede ${MAX_TARGET} caracteres`);
        tick(target.length);
        hold(COST.entry + textCost(target.length));
        result.set(textKey(keepText(attributes.get('Id') ?? '')), {
          type: keepText(type.slice(type.lastIndexOf('/') + 1)),
          target: keepText(target.startsWith('/') ? target.slice(1) : posix.join(folder, target)),
        });
      },
    });
    return result;
  }

  private sharedStrings(part: string | undefined): string[] {
    const strings: string[] = [];
    if (part === undefined) return strings;
    let current = '';
    let inText = false;
    let phonetic = 0;
    let fragment = '';
    let preserved = false;
    this.parse(part, {
      open: (name) => {
        if (name === 'si') current = '';
        else if (name === 'rPh') phonetic += 1;
        else if (name === 't') {
          inText = true;
          fragment = '';
        }
      },
      text: (value, preserve) => {
        if (!inText) return;
        fragment = appendPiece(fragment, value);
        this.checkString(fragment.length);
        preserved = preserve;
      },
      close: (name) => {
        if (name === 't') {
          inText = false;
          if (phonetic === 0) current = appendPiece(current, trimUnlessPreserved(fragment, preserved));
          this.checkString(current.length);
        } else if (name === 'rPh') phonetic -= 1;
        else if (name === 'si') {
          if (strings.length >= this.limits.maxCells) throw this.tooManyCells();
          const text = unescapeString(current);
          checkMarks(text, this.limits, `La cadena compartida ${strings.length}`);
          hold(16);
          strings.push(keepText(text));
        }
      },
    });
    return strings;
  }

  private dateStyles(part: string | undefined): boolean[] {
    const styles: boolean[] = [];
    if (part === undefined) return styles;
    const formats = new Map<string, string>();
    let inCellFormats = false;
    this.parse(part, {
      open: (name, attributes) => {
        this.checkCount(Math.max(styles.length, formats.size), MAX_STYLES, 'formatos de celda');
        tick(4);
        if (name === 'numFmt') {
          hold(COST.entry);
          formats.set(valueKey(Number(attributes.get('numFmtId'))), keepText(attributes.get('formatCode') ?? ''));
        }
        else if (name === 'cellXfs') inCellFormats = true;
        else if (name === 'xf' && inCellFormats) {
          const id = Number(attributes.get('numFmtId') ?? 0);
          styles.push(isDateFormat(id, formats.get(valueKey(id))));
        }
      },
      close: (name) => {
        if (name === 'cellXfs') inCellFormats = false;
      },
    });
    return styles;
  }

  private tooManyCells(): DocumentError {
    return new DocumentError('LIMIT_CELLS', `El libro excede ${this.limits.maxCells} celdas o cadenas`);
  }

  private worksheet(part: string, sheet: string, context: SharedContext): Cell[] {
    const cells: Cell[] = [];
    /** Solo se llena si alguna celda llega desordenada: en orden creciente no puede haber repetidas. */
    let seen: NumberSet | null = null;
    let lastKey = 0;
    let inData = false;
    let isWorksheet = false;
    let row = 0;
    let column = 0;
    let draft: CellDraft | null = null;
    let field: 'f' | 'v' | 't' | null = null;
    let phonetic = 0;
    let fragment = '';
    let preserved = false;

    this.parse(part, {
      open: (name, attributes) => {
        if (name === 'worksheet') isWorksheet = true;
        else if (name === 'sheetData') inData = true;
        else if (!inData) return;
        else if (name === 'row') {
          const declared = attributes.get('r');
          row = declared === undefined ? row + 1 : Number(declared);
          if (!Number.isInteger(row) || row < 1 || row > MAX_ROWS) throw invalid(`Hoja "${sheet}": número de fila inválido`);
          column = 0;
        } else if (name === 'c') {
          const declared = attributes.get('r');
          const position = declared === undefined ? { row, column: column + 1 } : parseCellRef(declared);
          if (position === null || position.row !== row || position.column > MAX_COLUMNS) {
            throw invalid(`Hoja "${sheet}": referencia de celda inválida "${declared ?? ''}" en la fila ${row}`);
          }
          ({ column } = position);
          const key = row * (MAX_COLUMNS + 1) + column;
          if (seen === null && key <= lastKey) {
            hold(cells.length * COST.entry);
            seen = new NumberSet();
            for (const cell of cells) {
              tick();
              seen.add(cell.row * (MAX_COLUMNS + 1) + cell.column);
            }
          }
          if (seen !== null) {
            if (seen.has(key)) throw invalid(`Hoja "${sheet}": celda ${cellRef(row, column)} duplicada`);
            hold(COST.entry);
            seen.add(key);
          }
          lastKey = key;
          this.cellCount += 1;
          if (this.cellCount > this.limits.maxCells) throw this.tooManyCells();
          const style = Number(attributes.get('s') ?? 0);
          draft = { row, column, type: attributes.get('t') ?? 'n', style, formula: null, value: null, inline: null };
        } else if (draft !== null) {
          if (name === 'rPh') phonetic += 1;
          if (name === 'f' || name === 'v' || name === 't') {
            field = name;
            fragment = '';
            }
        }
      },
      text: (value, preserve) => {
        if (field === null) return;
        fragment = appendPiece(fragment, value);
        this.checkString(fragment.length);
        preserved = preserve;
      },
      close: (name) => {
        if (name === 'sheetData') inData = false;
        if (draft === null) return;
        if (name === 'rPh') phonetic -= 1;
        if (name === field) {
          field = null;
          if (name === 'f') draft.formula = fragment.trim();
          else if (name === 'v') draft.value = draft.type === 'str' ? fragment : fragment.trim();
          else if (phonetic === 0) draft.inline = appendPiece(draft.inline ?? '', trimUnlessPreserved(fragment, preserved));
          this.checkString(draft.inline?.length ?? 0);
        }
        if (name === 'c') {
          tick(4);
          hold(CELL_BYTES);
          cells.push(this.finish(draft, sheet, context));
          draft = null;
        }
      },
    });
    if (!isWorksheet) throw invalid(`La parte de la hoja "${sheet}" no es una hoja de cálculo`);
    return cells;
  }

  private finish(draft: CellDraft, sheet: string, context: SharedContext): Cell {
    const { row, column } = draft;
    const formula = draft.formula === null ? null : keepText(draft.formula);
    const where = (): string => `Hoja "${sheet.slice(0, 64)}", celda ${cellRef(row, column)}`;
    const isFormula = formula !== null;
    const build = (type: Cell['type'], value: Cell['value'], raw: string, isoDate: string | null = null, isDate = false): Cell => ({
      row,
      column,
      type,
      value,
      raw,
      isDate,
      isoDate,
      formula,
      cache: !isFormula ? 'none' : context.recalculates ? 'stale' : 'valid',
    });
    // Algunos generadores guardan el error de una fórmula como texto (t="str") en vez de t="e".
    const textOrError = (value: string): Cell => build(isFormula && isErrorText(value) ? 'error' : 'string', value, value);
    /** El valor y el texto almacenado son la misma cadena. */
    const repeated = (type: Cell['type'], isoDate: string | null = null, isDate = false): Cell => {
      const kept = keepText(text ?? '');
      return build(type, kept, kept, isoDate, isDate);
    };
    const text = draft.type === 'inlineStr' ? draft.inline : draft.value;
    // `<v/>` vacío solo es un resultado real cuando la fórmula devuelve texto (t="str").
    if (text === null || (text === '' && draft.type !== 'str' && draft.type !== 'inlineStr')) {
      return { ...build('empty', null, ''), cache: isFormula ? 'missing' : 'none' };
    }
    switch (draft.type) {
      case 's': {
        const shared = isDigits(text) ? context.strings[Number(text)] : undefined;
        if (shared === undefined) throw invalid(`${where()}: índice de cadena compartida inválido "${text.slice(0, 64)}"`);
        return shared === '' ? build('empty', null, '') : textOrError(shared);
      }
      case 'str':
      case 'inlineStr': {
        const value = keepText(unescapeString(text));
        checkMarks(value, this.limits, where());
        // Una fórmula que devuelve "" tiene valor: la cadena vacía.
        return value === '' && !isFormula ? build('empty', null, '') : textOrError(value);
      }
      case 'b':
        if (!['0', '1', 'true', 'false'].includes(text)) throw invalid(`${where()}: booleano inválido "${text.slice(0, 64)}"`);
        return build('boolean', text === '1' || text === 'true', text);
      case 'e':
        return repeated('error');
      case 'd': {
        const iso = canonicalIso(text);
        if (iso === null) throw invalid(`${where()}: fecha ISO inválida "${text.slice(0, 64)}"`);
        return repeated('string', keepText(iso), true);
      }
      case 'n': {
        const value = Number(text);
        if (!isDecimal(text, true) || !Number.isFinite(value)) {
          throw invalid(`${where()}: número inválido "${text.slice(0, 64)}"`);
        }
        const isDate = context.dateStyles[draft.style] === true;
        const iso = isDate ? serialToIso(value, context.date1904) : null;
        return build('number', value, keepText(text), iso === null ? null : keepText(iso), isDate);
      }
      default:
        throw invalid(`${where()}: tipo de celda desconocido "${draft.type.slice(0, 64)}"`);
    }
  }
}

const OLE_SIGNATURE = Buffer.from('d0cf11e0a1b11ae1', 'hex');

export function readXlsxWorkbook(bytes: Uint8Array, options: ResolvedXlsxOptions, limits: DocumentLimits): Workbook {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer.subarray(0, 8).equals(OLE_SIGNATURE)) {
    if (buffer.includes(Buffer.from('EncryptedPackage', 'utf16le'))) {
      throw new DocumentError('XLSX_ENCRYPTED', 'El libro está protegido con contraseña; no se intenta descifrar');
    }
    throw new DocumentError('XLS_LEGACY_UNSUPPORTED', 'Formato no soportado: libro binario antiguo .xls');
  }
  return new XlsxReader(bytes, limits, options).read();
}
