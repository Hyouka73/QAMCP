# @qap/utcp

Librería interna para invocar herramientas HTTP y CLI mediante contratos tipados, versionados y reproducibles. No expone servidor MCP, binario ni almacén de credenciales: `@qap/mcp` es su único punto de entrada previsto.

## Regla normativa de acreditación

Un contrato UTCP acredita **invocación y preparación de datos**. **No acredita por sí solo requisitos funcionales de negocio.** Todo resultado lleva `accreditation.accreditsBusinessRequirements: false` como tipo literal, y el llamador no puede cambiarlo.

## Uso

```ts
const engine = createUtcpEngine({
  policy: {
    http: { allowPrivate: ['127.0.0.1:8080'], timeoutMs: 10_000 },
    cli: { commands: { seed: { executable: process.execPath, argsPrefix: ['C:/qa/seed.js'] } } },
  },
});
const { contracts, rejected } = engine.discover({ type: 'openapi', document, baseUrl: 'http://127.0.0.1:8080' });
const record = engine.register(contracts[0]);
const result = await engine.execute({ contractId: record.contractId, expectedSha256: record.sha256, args: { id: '7' } });
```

- `discover` acepta `utcp_manual`, `openapi` (3.0–3.2) y `cli`. Lo no admitido aparece en `rejected`; hay que revisarlo. `notices` enumera los contratos admitidos cuya salida **no se validará** (`output_not_validated`) y el motivo; incluye los que declaran un esquema sin restricciones (`{}`, solo `example`, solo `nullable`…).
- `discover` y `register` lanzan `UtcpError` con `code`. `execute` nunca lanza: devuelve `status` `ok | blocked | contract_violation | timeout | error` y un `code` estable.
- `execute({ signal })` admite un `AbortSignal`. Al abortarse se corta la petición HTTP o se mata el árbol de procesos, y el resultado es `status: 'error'`, `code: 'cancelled'`, sin `output`. Con la señal ya abortada no se consulta DNS, no se conecta ni se lanza nada (`evidence.dispatched: false`).
- `expectedSha256` es obligatorio. Si no es el vigente, el resultado es `contract_drift` y no se ejecuta nada.
- Una `urlTemplate` HTTP debe tener la forma `esquema://host[:puerto]/ruta`, sin espacios, caracteres de control, `\` ni credenciales. Los marcadores solo se admiten en la ruta: ningún argumento cambia el origen.
- Una palabra clave de JSON Schema no soportada impide registrar el contrato.
- Las credenciales se pasan en `execute({ headers })`, nunca en el contrato.
- Con `outputs`, la respuesta se valida una sola vez: el JSON interpretado si lo es, o el texto si el esquema es de tipo cadena o admite texto. OpenAPI aporta `outputs` cuando todas las respuestas 2xx comparten un esquema `application/json` soportado. Declare `type` en el esquema: según JSON Schema, `required` o `minimum` no restringen valores de otro tipo.
- `execute({ outputValidation })` decide si se comprueba `outputs`: `always` (por defecto), `unless_sensitive` (no, si el resultado lleva `sensitiveInputs: true`) o `never`. Sin comprobar, una salida que no cumple termina en `ok`.
- `execute({ withholdResponse })` retiene la respuesta para entregar el resultado a quien no debe conocerla, por ejemplo quien redactó el contrato: `never` (por defecto), `when_sensitive` (si el resultado lleva `sensitiveInputs: true`) o `always`. Entonces `evidence`, `output` y `cause` son null, no se comprueba `outputs` ni se siguen redirecciones, y `withheldEvidence` contiene la petición y las decisiones del guard, fijadas antes de enviar, más el estado HTTP, si la respuesta llegó entera y la duración redondeada a 100 ms. Ningún dato de la respuesta interviene en su redacción. `unredactedArgv` sigue presente.
- Un entero de la respuesta se valida por su texto, así que un identificador de 64 bits no se rechaza. `output.json` lo entrega como `number` y puede estar **redondeado**: en ese caso `output.unsafeIntegers` lista su ruta y su valor exacto (`{ path: '#/id', text: '1212092628029698048' }`), que también está en `output.text`. No cubre los decimales con más precisión que `number`, ni `enum`/`const`/límites con enteros de ese tamaño, porque el contrato ya los guarda redondeados. En los argumentos, un `int64` fuera del rango seguro se sigue rechazando.
- Solo `evidence` está redactada. `output` (la respuesta) y `unredactedArgv` (el `argv` exacto) van **sin redactar**: no los persista.
- `evidence.dispatched: true` en un fallo significa que el destino pudo recibir la petición. Reintentar puede duplicar efectos.
- `sensitiveInputs: true` indica que la invocación llevaba un valor sensible por su nombre, por `format: password` o por el entorno CLI: `output` podría repetirlo. No tiene en cuenta `sensitiveArgs` ni `headers`, que el llamador ya conoce, y es `false` si la solicitud se rechazó al validarla.
- `isCredentialName` se exporta para que el host rechace contratos que mapeen un argumento a una cabecera de credencial; la librería solo rechaza las credenciales fijas.

## Topes de coste

La validación y el descubrimiento son síncronos y la entrada puede ser hostil. Estos topes no se configuran:

| Trabajo | Tope | Al superarlo |
| --- | --- | --- |
| Validar argumentos o salida | 2000 ms en total y 250 ms por `pattern` | Última violación con `keyword: 'budget'`; nunca se da por válido |
| Violaciones por validación | 100 | Se devuelven las 100 primeras |
| Documento OpenAPI | 500 operaciones, 100 000 nodos expandidos y 16 777 216 caracteres expandidos | `discover` lanza `openapi_too_complex` |
| Operación OpenAPI | 20 000 nodos y 64 niveles | Solo esa operación va a `rejected` |
| Manual UTCP | 500 elementos en `tools` | `discover` lanza `manual_invalid` |

Los caracteres expandidos incluyen los esquemas copiados por cada `$ref`, las propias referencias, los nombres de parámetro y de esquema de seguridad y la URL del servidor.

## Qué contiene la evidencia

Nada de esto cambia la petición, que viaja intacta.

### Por defecto

La evidencia **no cita textos del destino**. Se garantiza que:

- del cuerpo, stdout y stderr solo quedan SHA-256, tamaño, `complete` y el tipo de contenido declarado. `excerpt` es `null`;
- de una URL que emite el servidor (`Location`, `Content-Location`, `Refresh`, `Link`, la cadena de redirecciones, la petición y las decisiones del guard tras un salto) se ocultan **todos** los valores de la consulta, el fragmento entero y las credenciales. Quedan esquema, host, puerto, ruta y nombres de parámetro;
- de las cabeceras de respuesta solo se muestran, y solo con su forma normal, `content-type`, `content-length`, `content-encoding`, `content-language`, `date`, `last-modified`, `expires`, `age`, `retry-after`, `cache-control`, `allow`, `etag` y las URL anteriores. Las de nombre sensible (`Set-Cookie`…) aparecen como `[REDACTED]`; las demás, como `[OMITTED bytes=… sha256=…]`;
- las violaciones de la salida no citan propiedades que el contrato no declara: indican su posición.

**No se garantiza** que falte un secreto que el servidor ponga en:

- el **host** de una URL o el contenido de **`etag`**, que se muestran tal cual;
- un segmento de **ruta**, un nombre de parámetro o un nombre de cabecera que parezca una palabra. Se oculta lo que parece un identificador opaco (un tramo de 8 o más caracteres con alguna cifra, o de 25 o más), lo que no es texto llano y lo que sigue a un segmento como `/token/` si no es una palabra en minúsculas. `/invitar/perro` se muestra.

De lo que aportan **el llamador, el contrato y el host** (URL inicial, cabeceras de la petición, `argv`) sí se muestra lo que no se reconoce como secreto. Se ocultan:

- las cabeceras de `execute({ headers })` y las de nombre sensible;
- los argumentos con `format: password`, los de nombre sensible (también anidados o por el nombre con que viajan) y los de `execute({ sensitiveArgs: ['ref'] })`;
- las variables de entorno CLI de nombre sensible.

Sus valores se buscan además en el resto de la evidencia, tal cual o codificados para URL o JSON. No se encuentran si el destino los transforma (base64, hash, troceado) ni si tienen menos de 4 caracteres o son `true`, `false`, `null` o `undefined`; `evidence.redaction.valuesNotSearched` indica cuántos hay. Un secreto que nadie señala y cuyo nombre no lo delata queda a la vista: use `sensitiveArgs`.

Las huellas se calculan sobre el contenido real: un secreto de poca entropía podría adivinarse por fuerza bruta.

### Con `execute({ evidenceExcerpts: true })`

`excerpt` incluye el principio del cuerpo, stdout y stderr (`policy.excerptChars`, 2048 por defecto), redactado. **Deja de garantizarse que la evidencia no contenga secretos del destino**: es el mejor esfuerzo. URL y cabeceras se tratan igual que por defecto.

La redacción analiza, unos dentro de otros hasta 8 niveles, JSON, URL, formularios, XML/HTML, codificación porcentual y pares `nombre: valor`, y oculta los valores conocidos y los de nombre sensible, enteros si son objetos o listas. También los JWT y `Bearer x`. Superado el límite de profundidad o de trabajo, oculta el fragmento. **No** detecta un secreto sin nombre reconocible (`su código es 123456`), codificado de otra forma (base64), en la ruta de una URL ni, con seguridad, en estructuras mal formadas o cortadas. Un contenido con bytes nulos se muestra como `[BINARY]`.

### Nombres sensibles

El nombre se separa en palabras (guiones, puntos, cifras, `camelCase`), sin tildes ni mayúsculas. Es sensible si:

- unido, contiene `authorization`, `cookie`, `apikey`, `accesskey`, `privatekey`, `authkey`, `token`, `secret`, `password`, `passwd`, `pwd`, `passphrase`, `credential`, `credencial`, `signature`, `sessionid`, `sessid`, `samlresponse`, `samlrequest` o `contrasena`;
- una palabra es `auth`, `oauth`, `jwt`, `sig`, `ticket`, `session`, `sid`, `otp`, `pin`, `cvv`, `bearer`, `assertion`, `clave`, `firma` o `sesion`;
- la última palabra es `key`, `keys` o `pass`;
- es `code`, o `code` junto a `access`, `device`, `user`, `verification`, `verifier`, `reset`, `login`, `recovery`, `mfa` o `sms`.

No lo son `keyboard`, `monkey`, `author`, `design`, `status_code` ni `keyCount`. Sí, por prudencia, `primary_key` o `ticket` aunque no lleven un secreto. `policy.sensitiveNames` añade nombres, que coinciden por palabras completas: `numero_socio` alcanza a `numeroSocio`.

Esta lista solo afecta a la evidencia. Qué cabeceras se retiran al cambiar de origen y qué contratos se rechazan por llevar una credencial fija depende de una lista más corta (`authorization`, `cookie`, `api-key`, `token`, `secret`, `password`, `pwd`, `credential`, `signature`, `session-id`, `private-key`), de `format: password` y de `sensitiveArgs`. Marque con `sensitiveArgs` una credencial como `X-Auth-Key` para que no siga a una redirección.

## Política de destino (SSRF) por defecto

| Caso | Comportamiento |
| --- | --- |
| Esquemas | Solo `http:` y `https:`; sin credenciales en la URL |
| `allowedOrigins` | Opcional. Si se indica, solo se conecta a esos orígenes exactos. Se comprueba la URL final, en cada salto y antes de resolver DNS (`blocked_origin_not_allowed`) |
| Metadatos de nube conocidos | Siempre bloqueados, aunque la allowlist los incluya, también incrustados en una IPv6 |
| Rangos privados, locales y reservados, `localhost` | Bloqueados salvo `allowPrivate` (`host:puerto` exacto o CIDR) |
| DNS | Todas las direcciones deben ser válidas; se conecta solo a las validadas |
| Redirecciones | No se siguen. Con `followRedirects`, cada salto se revalida, se prohíbe `https` → `http`, y al cambiar de origen se retiran las cabeceras sensibles y no se reenvía el cuerpo |

Una entrada `nombre:puerto` autoriza las direcciones privadas a las que resuelva ese nombre. `localhost` solo se desbloquea por `localhost:puerto`, no por CIDR.

Sin `allowedOrigins`, los destinos públicos están permitidos. Una IPv6 que incruste IPv4 (NAT64, 6to4, mapeada) solo se desbloquea con un CIDR IPv6.

## CLI

Denegado por defecto. Cada comando se asocia a un ejecutable absoluto, se lanza sin shell y cada argumento ocupa su propio elemento de `argv`. Para intérpretes como `node`, use `argsPrefix`: sin él, un contrato podría aportar código arbitrario con `-e`.

El entorno parte vacío, pero en Windows el propio runtime añade variables del sistema como `PATH`, `SYSTEMROOT` y `USERPROFILE`.

## Limitación conocida en Windows

Con Node 22.x, 24 anterior a la 24.16.0 o 26.0.0, un proceso que abre conexiones TCP puede abortar con `0xc0000409`, con baja probabilidad y sin que este paquete pueda interceptarlo. Es un defecto de Node: usa la 24.16.0 o posterior, o la 26.1.0 o posterior. Medidas, reproducción y causa: [docs/caida-connect-windows.md](docs/caida-connect-windows.md).
