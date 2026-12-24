import { crc32, deflateRawSync } from 'node:zlib';

/** Generador de ZIP/XLSX para pruebas. No importa nada de `src/`. */

export interface ZipPart {
  readonly name: string;
  readonly data: string | Uint8Array;
  readonly store?: boolean;
  /** Sobrescrituras para construir archivos dañados. */
  readonly crc?: number;
  readonly declaredSize?: number;
  readonly method?: number;
  readonly flags?: number;
  readonly zip64?: boolean;
}

export function buildZip(parts: readonly ZipPart[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const raw = Buffer.from(part.data);
    const body = part.store === true ? raw : deflateRawSync(raw);
    const name = Buffer.from(part.name);
    const crc = part.crc ?? crc32(raw);
    const size = part.declaredSize ?? raw.length;
    const method = part.method ?? (part.store === true ? 0 : 8);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(part.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const extra = Buffer.alloc(part.zip64 === true ? 20 : 0);
    if (part.zip64 === true) {
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(16, 2);
      extra.writeBigUInt64LE(BigInt(size), 4);
      extra.writeBigUInt64LE(BigInt(body.length), 12);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(part.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(part.zip64 === true ? 0xffffffff : body.length, 20);
    central.writeUInt32LE(part.zip64 === true ? 0xffffffff : size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name, extra);
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';

export interface SheetSpec {
  readonly name: string;
  readonly state?: string;
  /** Contenido de `<sheetData>`. */
  readonly rows: string;
  readonly type?: string;
}

export interface WorkbookSpec {
  readonly sheets: readonly SheetSpec[];
  /** Contenido de `<sst>`. */
  readonly shared?: string;
  /** Contenido de `<styleSheet>`. */
  readonly styles?: string;
  /** Elementos extra de `<workbook>` antes y después de `<sheets>`. */
  readonly workbookPr?: string;
  readonly calcPr?: string;
}

export function xlsxParts(spec: WorkbookSpec): ZipPart[] {
  const sheets = spec.sheets.map((sheet, i) => {
    const state = sheet.state === undefined ? '' : ` state="${sheet.state}"`;
    // Los sheetId no siguen el orden de las pestañas: el orden lo da la posición en <sheets>.
    return `<sheet name="${sheet.name}" sheetId="${50 - i}"${state} r:id="rId${i + 1}"/>`;
  });
  const relations = spec.sheets.map(
    (sheet, i) => `<Relationship Id="rId${i + 1}" Type="${OFFICE}/${sheet.type ?? 'worksheet'}" Target="worksheets/sheet${i + 1}.xml"/>`,
  );
  if (spec.styles !== undefined) relations.push(`<Relationship Id="rIdS" Type="${OFFICE}/styles" Target="styles.xml"/>`);
  if (spec.shared !== undefined) relations.push(`<Relationship Id="rIdT" Type="${OFFICE}/sharedStrings" Target="/xl/sharedStrings.xml"/>`);
  const parts: ZipPart[] = [
    { name: '[Content_Types].xml', data: `${DECLARATION}<Types xmlns="${PACKAGE}/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>` },
    {
      name: '_rels/.rels',
      data: `${DECLARATION}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      data: `${DECLARATION}<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}">${spec.workbookPr ?? ''}<sheets>${sheets.join('')}</sheets>${spec.calcPr ?? ''}</workbook>`,
    },
    { name: 'xl/_rels/workbook.xml.rels', data: `${DECLARATION}<Relationships xmlns="${PACKAGE}/relationships">${relations.join('')}</Relationships>`, store: true },
    ...spec.sheets.map((sheet, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: `${DECLARATION}<worksheet xmlns="${MAIN}"><dimension ref="A1:ZZ999"/><sheetData>${sheet.rows}</sheetData><pageMargins left="0.7"/></worksheet>`,
    })),
  ];
  if (spec.styles !== undefined) parts.push({ name: 'xl/styles.xml', data: `${DECLARATION}<styleSheet xmlns="${MAIN}">${spec.styles}</styleSheet>` });
  if (spec.shared !== undefined) parts.push({ name: 'xl/sharedStrings.xml', data: `${DECLARATION}<sst xmlns="${MAIN}">${spec.shared}</sst>` });
  return parts;
}

export function buildXlsx(spec: WorkbookSpec): Buffer {
  return buildZip(xlsxParts(spec));
}

/** Celda numérica, de texto en línea o en blanco con la referencia dada. */
export function inlineCell(ref: string, value: string | number): string {
  return typeof value === 'number' ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
}

/** Tabla sencilla con cadenas en línea, como las exporta LibreOffice u openpyxl en modo escritura. */
export function inlineRows(table: readonly (readonly (string | number | null)[])[]): string {
  return table
    .map((cells, r) => {
      const body = cells.map((value, c) => (value === null ? '' : inlineCell(`${String.fromCharCode(65 + c)}${r + 1}`, value)));
      return `<row r="${r + 1}">${body.join('')}</row>`;
    })
    .join('');
}
