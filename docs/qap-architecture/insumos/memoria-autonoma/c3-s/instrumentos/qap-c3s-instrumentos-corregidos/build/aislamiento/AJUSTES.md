# Carril C — aislamiento/autorización/contrato C3-S: ajustes

**Naturaleza: correcciones de instrumento pre-ejecución, NO ajustes de
hipótesis.** Nada de esto cambia umbrales (§3.3 literales), denominador
`D_unificado`, GT, elegibilidad congelada ni semántica del contrato; no se
ejecutó C3-S, no se deselló nada, no se leyó material sellado/financiero
(solo nombres en el manifiesto), no se tocó el núcleo ni 0D. Por tanto:

- Contadores **C1/C2/C3 = 2/2 intactos** (agotados, no reiniciados).
- Ajustes **C3-S (§3.5) no consumidos ni reiniciados**: un ajuste §3.5 es
  un cambio sobre desarrollo tras observar resultados; aquí no hubo
  ejecución ni resultados que observar, y corregir la puerta de
  autorización/aislamiento y una referencia textual residual antes de
  correr es preparación del instrumento, no iteración sobre la hipótesis.
  Si el dictamen exigiera registrarlo, que conste como corrección de
  instrumento con esta justificación, sin consumir el cupo.

## Correcciones

1. **Autorización vinculada al manifiesto** (`autorizacion.py`). La base
   (`build/harness/harness.py`, `evaluar_financiera`) aceptaba cualquier
   archivo de autorización no vacío. Ahora la autorización JSON debe
   contener `manifest_sha256` exacto del manifiesto congelado, `alcance`
   = `evaluar-financiera`, `identidad` no vacía y `expiracion` ISO-8601
   con zona horaria en el futuro. Sin coincidencia: bloqueado **antes** de
   resolver/leer la entrada o cualquier sellado (probado por orden de
   error). Verificar el manifiesto hashea el archivo manifiesto y las
   entradas no selladas; las selladas se reportan solo nombre/hash, sin
   abrirlas.
2. **Aislamiento efectivo** (`autorizacion.py`). Rutas con componente
   `sealed`/`sellado`/`sellada` rechazadas por defecto, en la ruta léxica
   y tras resolver symlinks; con base declarada, `..` y symlinks que
   escapan se rechazan; entrada dentro de `sealed/` rechazada aun con
   autorización válida.
3. **Paquete de instrumentos sin sellado en claro (tensión declarada).**
   El manifiesto base (62 entradas; solo se inspeccionaron nombres)
   lista 2 rutas `build/referencia/sealed/…` dentro del mismo árbol del
   paquete: un ZIP del árbol completo incluiría el sellado en claro.
   Diseño corregido: el manifiesto conserva nombre+hash de lo sellado,
   pero su contenido queda **fuera del ZIP de instrumentos** (externo o
   cifrado); `particionar_manifiesto` separa y `auditar_zip_instrumentos`
   rechaza ZIPs con rutas selladas/traversal leyendo solo el directorio
   central. (En la copia inspeccionada faltaban 11/62 archivos
   financieros/de referencia, incluidos los 2 sellados: no se leyó
   contenido sellado alguno.)
4. **Referencia residual §5 (línea ~766 del contrato).** Decía
   «factibilidad de derivación ≥0.95 sobre `D_unificado`»; corregida a
   «sobre las obligaciones **elegibles E**», alineada con la métrica ya
   congelada en §3.1/§3.3.4. La cobertura ≥75% sobre el denominador
   completo `D_unificado` queda intacta. Es el único cambio textual del
   contrato (1 línea).

## Pendiente de integración (fuera de este carril)

- Cablear `autorizacion.autorizar_ejecucion` en `evaluar-financiera` del
  harness y en el validador; hasta entonces la base sigue aceptando un
  archivo no vacío. Este carril solo escribió en su directorio.
- Tras integrar y corregir el contrato, **regenerar/recongelar el
  manifiesto**: la autorización debe ligarse al hash del manifiesto
  final, no al de la base inspeccionada (por diseño, el antiguo dejará
  de coincidir).
- Empaquetar instrumentos excluyendo lo sellado según el punto 3 y
  auditar el ZIP resultante antes de entregar.

## Evidencia

- `tests_aislamiento.py`: 21/21 PASS (match/mismatch sintéticos sin
  sellado real, expiración/identidad/alcance, orden de bloqueo,
  symlink/traversal, manifiesto sin abrir sellado, ZIP con/sin sellado).
