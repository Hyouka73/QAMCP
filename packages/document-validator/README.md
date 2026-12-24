# @qap/document-validator

Validación determinista de PDF, XLSX y CSV producidos por la aplicación bajo prueba. Es una librería
interna que consume `@qap/mcp`: sin LLM, sin red, sin servidor MCP propio, sin dependencias externas y
sin escritura en disco.

```ts
import { serializeEvidence, toQapVerdicts, validatePdf, validateXlsx } from '@qap/document-validator';

const evidence = validatePdf(bytes, {
  name: 'reporte.pdf',
  assertions: [
    { id: 'total', type: 'pdf.textContains', text: 'Total: $1,234.50', page: 1 },
    { type: 'pdf.textAbsent', text: 'undefined' },
    { type: 'pdf.pageCount', equals: 3 },
  ],
});
evidence.verdict;            // PASS | FAIL | INDETERMINATE | ERROR
serializeEvidence(evidence); // JSON canónico: misma entrada, mismos bytes
toQapVerdicts(evidence);     // proyección a los contratos de @qap/shared
```

Un documento dañado u hostil, un límite excedido o una solicitud mal formada no lanzan: quedan en el resultado como
`ERROR` con su código. Hay dos excepciones que la librería no puede capturar ni evitar siempre: que el proceso agote su
memoria y que una operación nativa larga lo bloquee. **Con documentos que no sean de confianza, evalúa en un proceso aparte
que puedas matar**; ver [Entrada hostil](#entrada-hostil).

| Función | Uso |
| --- | --- |
| `validatePdf`, `validateXlsx`, `validateCsv` | Evalúan aserciones sobre bytes en memoria |
| `validateDocument` | Igual, con `kind: 'pdf' \| 'xlsx' \| 'csv'` |
| `validateDocumentFile` | Lee una ruta y valida. **Confinar la ruta es responsabilidad del llamador** |
| `extractPdfText`, `readXlsx`, `readCsv` | Lectura sin aserciones; devuelven `{ ok, value }` o `{ ok, error }` |

## Aserciones

| Tipo | Comprueba |
| --- | --- |
| `pdf.textContains`, `pdf.textAbsent`, `pdf.textOrder` | Presencia, ausencia y orden de texto literal, en el documento o en `page` |
| `pdf.textMatches` | Regex (`pattern`, `flags`) sobre la forma de búsqueda, con sus saltos de línea; sin texto que evaluar es `INDETERMINATE` |
| `pdf.pageCount` | `equals` o `min`/`max` |
| `pdf.metadata` | Clave de `/Info`: `equals`, `pattern` o `present` |
| `sheet.names` | `mode`: `exact`, `contains` u `order` |
| `sheet.dimensions` | `rows` y `columns` (`equals` o `min`/`max`) según las celdas con contenido |
| `sheet.headers` | Encabezados de la fila `row`; `ordered`, `allowExtra` |
| `sheet.cell` | `equals` estricto por tipo (`null` = vacía) o `dateEquals` ISO |
| `sheet.number` | \|actual − esperado\| ≤ max(`absoluteTolerance`, `relativeTolerance`·\|esperado\|) |
| `sheet.noFormulaErrors` | Libro, hoja o rango sin errores de fórmula, en inglés o español; `errorValues` añade textos |
| `sheet.schema` | Tipo, nulos, unicidad, rango, longitud, enum y regex por columna |
| `csv.wellFormed` | Sin filas irregulares, comillas sueltas ni CR sueltos |

Las aserciones `sheet.*` valen también para CSV (sin `sheet`). Una propiedad desconocida es `ERROR`,
para que una errata no relaje la comprobación.

## Contrato de veredictos

- **PASS**: evaluada por completo y se cumple.
- **FAIL**: hay un defecto observable; incluye `expected`, `actual` y `location`.
- **INDETERMINATE**: el contenido no permite decidir. Lleva `code` y `reason`.
- **ERROR**: fallo técnico, límite excedido o aserción mal definida. Lleva `code` y `reason`.

El agregado es `FAIL` > `ERROR` > `INDETERMINATE` > `PASS`. Cero aserciones es `INDETERMINATE`; un
documento ilegible es siempre `ERROR`.

Encontrar un texto es concluyente aunque otra página no se pueda leer; **no** encontrarlo solo lo es
si todo el ámbito se decodificó. Una regex exige siempre el ámbito completo. Si coincide con la cadena
vacía o contiene una negación (`(?!…)`, `(?<!…)`), afirma una ausencia y se le exige lo mismo que a
`pdf.textAbsent`: que ninguna página carezca de texto. La excepción es una página en blanco (sin
operadores que pinten, imágenes ni anotaciones), que cuenta como evaluada si otra del ámbito tiene
texto; `textAbsent` las informa en `blankPages`.

En `sheet.schema`, un `PASS` implica que `columnsChecked` cubre todas las columnas declaradas. Cuentan
las opcionales cuya ausencia es concluyente, que se listan en `optionalColumnsAbsent`. Si un encabezado
es una fórmula sin valor fiable o un error de fórmula (también escrito como texto: `#REF!`, `#¡REF!`),
cualquier columna buscada por `header` queda `INDETERMINATE` (`SCHEMA_HEADER_UNRESOLVED`), igual que
`sheet.headers`. Tampoco se da por ausente una columna opcional si un encabezado se ve igual que ella.

| Aquí | `StepExecutionVerdict` | Plano epistémico |
| --- | --- | --- |
| `PASS` / `FAIL` | `PASS` / `FAIL` | `pass` / `fail` |
| `INDETERMINATE` | `not_run` + mensaje | `indeterminate` + `indeterminacy_reason` |
| `ERROR` | `technical_error` + mensaje | `indeterminate` + `technical_error: …` |

## Forma de búsqueda del texto PDF

El texto extraído y el buscado se comparan tras el mismo plegado, en este orden:

1. NFC. Un guion opcional (U+00AD) a final de línea se elimina junto con el salto.
2. Se eliminan los caracteres ignorables (`Default_Ignorable_Code_Point`: U+200B–U+200F, U+2060, U+FEFF,
   U+00AD, selectores de variación…).
3. Todo espacio Unicode (U+00A0, U+2000–U+200A, U+202F, U+3000…) pasa a ser un espacio normal.
4. NFKC carácter a carácter: ligaduras (`ﬁ` → `fi`), ancho completo o medio, formas de presentación, `…` →
   `...`, `Ⅳ` → `IV`, `µ` → `μ`. **Se conservan** superíndices, subíndices, fracciones, `ª º ™ №`, números y
   letras en círculo o cuadro, unidades con exponente (`㎡`), acentos sueltos y lo que ocupe más de 4 caracteres.
5. Se igualan códigos con el mismo dibujo: `‐ ‑` → `-`, `⁄ ∕` → `/`, `∆` → `Δ`, `∙` → `·`, `ˉ` → `¯`, `Ð` → `Đ`.
6. NFC. En las aserciones literales, además, `normalizeWhitespace` y `caseInsensitive`.

Mayúsculas y diacríticos cuentan. También se distinguen `−` y `–` de `-`, y las comillas tipográficas de las
rectas. En una regex se pliegan también los caracteres literales del patrón, salvo dentro de `[…]`; si
eso puede cambiar el resultado, es `INDETERMINATE`. Si el original difiere, la evidencia lleva `match` (forma
comparada) y `original`; `comparedAs` aparece si se plegó lo buscado.

Si el texto no aparece así, pero sí en otra lectura posible, el resultado es `INDETERMINATE` y `possibleMatch`
muestra el fragmento (en las regex, solo el motivo):

| Caso | Código |
| --- | --- |
| Espacios o saltos inferidos, palabra cortada entre líneas con o sin guion, U+00AD que podría verse como guion | `PDF_TEXT_SEGMENTATION_AMBIGUOUS` |
| Acentos dibujados aparte de la letra (LaTeX); texto de derecha a izquierda, que puede estar en orden visual | `PDF_TEXT_READING_AMBIGUOUS` |
| Caracteres de uso privado, frecuentes en viñetas de Word: la página no acredita ausencias | `PDF_FONT_UNDECODABLE` |

`pdf.metadata` y las aserciones `sheet.*` comparan el valor almacenado exacto, sin este plegado (los errores de
fórmula sí se reconocen con él).

## Límites por defecto (`limits`)

| Límite | Valor | Límite | Valor |
| --- | --- | --- | --- |
| `maxEvaluationMs` | 5 000 (`0` lo desactiva) | `maxMemoryBytes` | 256 MiB |
| `maxFileBytes` | 50 MiB | `maxTextLength` | 10 000 000 |
| `maxEntryBytes` | 64 MiB | `maxZipEntries` | 10 000 |
| `maxTotalBytes` | 128 MiB | `maxCells` | 1 000 000 |
| `maxPdfStreamBytes` | 16 MiB | `maxAssertions` | 1 000 |
| `maxStringLength` | 1 MiB | `maxRegexPatternLength` | 1 000 |
| `maxCombiningMarks` | 30 | `maxRegexInputLength` | 5 000 000 |
| `maxOperandItems` | 100 000 | `regexTimeoutMs` | 1 000 |
| `maxParsedItems` | 4 000 000 | `maxReportedFindings` | 100 |
| `maxObjects` | 500 000 | `maxDepth` | 64 |
| `maxPages` | 5 000 | `maxContentOperators` | 2 000 000 |

Excederlos produce `ERROR` con código `LIMIT_*` (o `REGEX_TIMEOUT`). Se comprueban **durante** la lectura:
un archivo de pocos KB que se expande a cientos de MB se corta antes de materializarse.

- `maxPdfStreamBytes` acota cada stream PDF decodificado y la suma de los `/Contents` de una página;
  `maxEntryBytes`, las partes de un XLSX.
- `maxTotalBytes` cuenta cada reutilización de un stream PDF, no solo su primera decodificación.
- `maxStringLength` vale por operando PDF, celda, cadena compartida, campo CSV y atributo de cualquier XML. Una etiqueta
  XML entera no puede pasar de cuatro veces ese valor (o 65 536 caracteres, si es más).
- `maxOperandItems` acota los arrays y diccionarios de un operador; `maxParsedItems`, los de toda la
  estructura, las fuentes y los CMaps. Los elementos de un `TJ` cuentan además como operadores.
- `maxTextLength` cuenta el texto que llega a las páginas. El decodificado, que incluye el repetido, el oculto, los
  `/ActualText` y las notas de anotaciones, no puede pasar de cuatro veces ese valor (`LIMIT_TEXT_LENGTH`).
- `maxCombiningMarks` es el máximo de marcas combinantes seguidas (diacríticos sobre una misma letra). Se aplica
  al texto de cada página, los `/ActualText`, los metadatos que se consultan, los campos CSV, los textos de celda y
  nombres de hoja de un XLSX, y los textos buscados, `header` de `sheet.schema` y `errorValues`. Los caracteres ignorables
  intercalados no interrumpen la cuenta. Excederlo es `ERROR` `LIMIT_COMBINING_MARKS`: en un PDF, para las
  aserciones cuyo ámbito incluye esa página; en CSV y XLSX, para todo el documento, aunque la celda no se consulte.

En la evidencia, un texto de más de 2 048 caracteres se recorta y se marca con su longitud y el SHA-256
del original, y las listas se cortan en 1 000 elementos. `serializeEvidence` no lanza.

### Plazo y memoria

La API es síncrona: mientras dura una llamada, el event loop está ocupado. Dos límites acotan la llamada **entera**
(lectura, todas las aserciones y evidencia), no cada aserción:

- **`maxEvaluationMs`** es un plazo cooperativo: los bucles que dependen del documento leen el reloj al menos cada 32
  vueltas cobradas, cueste lo que cueste cada una. Al vencer, toda la llamada es `ERROR` `LIMIT_EVALUATION_TIME`, también
  las aserciones que ya se habían evaluado. No interrumpe una operación nativa en curso (descomprimir un stream, normalizar
  un tramo de texto), así que la llamada acaba después del plazo, y **ese exceso no está acotado**: suele ser de décimas de
  segundo, pero hay documentos de pocos KB que lo llevan a decenas de segundos.
- **`maxMemoryBytes`** suma una estimación de lo que se retiene del documento, con las copias pasajeras grandes; excederla es
  `ERROR` `LIMIT_MEMORY`. No es la memoria real del proceso, ni incluye los bytes de entrada, y **puede quedarse corta**: un
  documento hostil puede agotar un heap de 512 MB sin que salte. El RSS es mayor que el heap, porque incluye el documento
  descomprimido y lo que el recolector aún no ha liberado.

#### Entrada hostil

Los límites de este paquete son defensa en profundidad, de mejor esfuerzo: cortan pronto y con un código claro la mayoría de
los documentos abusivos, pero no son una garantía. Se conocen vías que los eluden:

- **Tiempo**: `String.prototype.normalize` es nativo, no se puede interrumpir y cuesta el cuadrado de la longitud en series
  de ciertas letras que se componen sin ser marcas combinantes (p. ej. U+16D67), que `maxCombiningMarks` no cuenta. Un PDF
  de 2,5 KB bloquea la llamada decenas de segundos, según el equipo.
- **Memoria**: los arrays cortos y los operandos que retienen los formularios anidados se cobran por menos de lo que ocupan.
  Un PDF de 44 KB agota un heap de 512 MB sin llegar a `LIMIT_MEMORY`.

La garantía la da el aislamiento: el puerto de documentos de `@qap/mcp` evalúa cada documento en un proceso hijo con topes
duros de tiempo y de heap, y lo mata si los supera. Quien use esta librería directamente con documentos que no sean de
confianza debe aislarla igual. Un `worker_thread` no basta: `terminate()` no interrumpe una operación nativa en curso.

#### Reproducibilidad y patrones

**El plazo depende de la máquina.** El resto de límites da siempre el mismo resultado para el mismo documento; este no: un
documento legítimo muy grande en una máquina lenta puede dar `ERROR` y en otra evaluarse. Nunca produce un `PASS` o un
`FAIL` falso. Si necesitas que el resultado no dependa del tiempo, usa `maxEvaluationMs: 0`; quedan los demás límites, que
acotan el trabajo pero no los segundos. Como referencia, un PDF de 200 páginas de texto con 100 aserciones o un XLSX de
50 000 × 15 celdas tardan entre 0,3 y 4 s.

Subir los límites resta protección. En concreto, normalizar una secuencia de marcas cuesta el cuadrado de su longitud:
no subas mucho `maxCombiningMarks`.

**Los patrones del llamador** (`pdf.textMatches`, `pattern` de metadatos y de `sheet.schema`) son otro riesgo de tiempo que el
paquete no elimina. Una regex catastrófica bloquea el event loop hasta `regexTimeoutMs` por evaluación, o hasta que venza
el plazo si queda menos; con el plazo desactivado, los topes de cada evaluación se suman. El corte lo aplica el motor de
JavaScript, no este paquete, y cerca del tope el resultado depende de la máquina (siempre hacia `ERROR`). Solo se limita la
longitud del patrón (`maxRegexPatternLength`). Si los patrones no son de confianza, evalúa en un proceso aparte que puedas terminar.

## Qué conviene saber

- **El orden del texto PDF es el de pintado**, no el visual. Suelen coincidir, pero un productor puede
  pintar pies o columnas en otro orden.
- **Los espacios y saltos de un PDF a veces se infieren** por la posición. Un texto que solo aparece al
  ignorarlos es `INDETERMINATE`, incluso si une dos celdas contiguas (`1` y `0` al buscar `10`).
- **Solo se evalúa la capa de texto.** `pdf.textAbsent` informa de las páginas con imágenes
  (`pagesWithImages`); con `strictImages: true` pasa a `INDETERMINATE`. El texto blanco, tapado,
  recortado o invisible cuenta como texto. No se detecta una palabra partida si se pinta otro texto entre
  sus dos partes (columnas) o si continúa en otra página, ni se reconocen letras dibujadas como trazos vectoriales si la página tiene además otro texto.
- **Se confía en la codificación declarada.** Si un PDF miente en `ToUnicode`, `/Differences` o
  `/ActualText`, el texto extraído es el declarado, no el que se ve. Tampoco se igualan letras de
  otros alfabetos con el mismo dibujo (`А` cirílica y `A` latina).
- **Los errores de fórmula** se reconocen por el tipo de celda o, si hay fórmula, por su valor en caché.
  En CSV, por el texto completo del campo. Formas conocidas: `FORMULA_ERRORS_BY_LANGUAGE` (`en`, `es`).
- **Excel guarda el valor binario**: lo que muestra como 8.2 puede ser `8.199999999999999`. Para
  importes calculados usa `sheet.number` con tolerancia.
- **Las fórmulas no se recalculan.** Sin valor en caché, o con `fullCalcOnLoad`, son `INDETERMINATE`;
  `xlsx.trustStaleFormulaCache` acepta el segundo caso.
- **El CSV no se autodetecta**: delimitador (`,`), codificación (`utf-8`) y separadores se declaran.

## No soportado

| Caso | Resultado |
| --- | --- |
| PDF cifrado | `ERROR` `PDF_ENCRYPTED` |
| PDF con xref dañada (no se reconstruye) | `ERROR` `PDF_XREF_INVALID`, `PDF_OBJECT_OFFSET_INVALID`, `PDF_STARTXREF_MISSING` |
| Filtros LZW, RunLength y otros en contenido | `INDETERMINATE` `PDF_FILTER_UNSUPPORTED` (`ERROR` si afecta a la estructura del archivo) |
| Página escaneada (sin OCR) | `INDETERMINATE` `PDF_PAGE_WITHOUT_TEXT` |
| Fuente CID sin `ToUnicode`, o simbólica sin codificación | `INDETERMINATE` `PDF_FONT_UNDECODABLE` |
| Texto en capas opcionales ocultas o anotaciones solo imprimibles | `INDETERMINATE` `PDF_OPTIONAL_CONTENT_HIDDEN` |
| Campos, notas y anotaciones con texto (o sellos) sin apariencia | `INDETERMINATE` `PDF_ANNOTATION_WITHOUT_APPEARANCE` |
| Texto en patrones de mosaico, máscaras de transparencia o glifos Type3; notas emergentes; XFA; `/NeedAppearances`; XObjects PostScript o de otro archivo | `INDETERMINATE` `PDF_TEXT_NOT_EXTRACTED` |
| `/Contents` que apunta a un objeto inexistente | `ERROR` `PDF_CONTENT_MISSING` |
| Clave ausente de `/Info` cuando hay metadatos XMP (no se leen) | `INDETERMINATE` `PDF_METADATA_ONLY_IN_XMP` |
| `.xls`, `.xlsb`, libro con contraseña | `ERROR` `XLS_LEGACY_UNSUPPORTED`, `XLSB_UNSUPPORTED`, `XLSX_ENCRYPTED` |
| ODS y otros paquetes | `ERROR` `SPREADSHEET_FORMAT_UNSUPPORTED` |
| Directorio ZIP64, ZIP multivolumen | `ERROR` `ZIP_INVALID` |
| Hojas de macro, en `sheet.noFormulaErrors` sobre el libro | `INDETERMINATE` `SHEET_NOT_A_WORKSHEET` |
| Celdas combinadas, comentarios, gráficos, filas ocultas, formato condicional | Se ignoran; en una combinación solo tiene valor la celda superior izquierda |

El catálogo completo de códigos está en `DOCUMENT_CODES`.
