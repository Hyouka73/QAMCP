/** Claves y códigos de catálogo de un negocio: identifican algo, no abren nada. */
const CATALOG = 'productos?|art[ií]culos?|pedidos?|cat[aá]logos?|materiales|material|facturas?|facturaci[oó]n|sku|inventarios?|pa[ií]s(?:es)?|monedas?|divisas?|categor[ií]as?|registros?|sucursal(?:es)?|m[oó]dulos?|' +
  'rastreo|spei|sat|cfdi|rfc|curp|unidad(?:es)?|medidas?|tipos?|cr[eé]ditos?|pr[eé]stamos?|observaci[oó]n(?:es)?|conceptos?|movimientos?|operaci[oó]n(?:es)?|transacci[oó]n(?:es)?|instituci[oó]n(?:es)?|bancos?|plazas?|' +
  'estados?|municipios?|entidad(?:es)?|localidad(?:es)?|colonias?|impuestos?|r[eé]gimen|reg[ií]menes|uso|formas?|m[eé]todos?|servicios?|actividad(?:es)?|giros?|sector(?:es)?|destinos?|l[ií]neas?|convenios?|contratos?|' +
  'p[oó]lizas?|garant[ií]as?|carteras?|grupos?|zonas?|regi[oó]n(?:es)?|rutas?|centros?|departamentos?|[aá]reas?|puestos?|n[oó]minas?|referencias?|periodos?|tarifas?|planes|plan|seguros?|prevenci[oó]n|bur[oó]|' +
  'otorgantes?|frecuencias?|estatus|status|errores|error|rechazos?|devoluci[oó]n(?:es)?|motivos?|causas?|documentos?|reportes?|comisi[oó]n(?:es)?|tasas?|cargos?|abonos?|asientos?|subcuentas?|cuentas? contables?|' +
  'dispersi[oó]n(?:es)?|cobranzas?|cobros?|promesas?|pagos?|descuentos?|cupon(?:es)?|cup[oó]n|proyectos?|activos?|lotes?|embarques?|env[ií]os?|lada|barras|respuesta|resultado|clasificaci[oó]n|identificaci[oó]n fiscal|agrupador(?:es)?';
/** «clave de sucursal: 0045», «clave de producto CR-101», «clave interbancaria». */
export const BUSINESS_CODE = new RegExp('(?<!\\p{L})(?:claves?|c[oó]digos?|codes?)[\\s_]+(?:(?:[uú]nic[oa]s?|num[eé]ric[oa]s?|intern[oa]s?)\\s+)?(?:(?:del?|de la|de las|de los|para el|para la)\\s+)?(?:(?:' + CATALOG + ')|' +
  'interbancari[oa]s?|bancari[oa]s?|catastral(?:es)?|contables?|presupuestal(?:es)?|fiscal(?:es)?|postal(?:es)?|swift|bic|for[aá]neas?|primarias?)(?![\\p{L}\\d])(?!\\s+(?:del?|de la|de los|para el|para la)?\\s*(?:accesos?|seguridad|usuarios?))', 'giu');

const WHOLE_NAME = new RegExp(`^(?:${BUSINESS_CODE.source})$`, 'iu');
/** ¿Es el nombre de un campo, ya separado en palabras, un código de catálogo? «clave banco» sí; «clave acceso», no. */
export const isBusinessCodeName = (words: string): boolean => WHOLE_NAME.test(words);
