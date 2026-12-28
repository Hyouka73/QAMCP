/**
 * Reconoce un secreto que se cuenta con palabras: «la contraseña es girasol», «código de acceso: 889912», «NIP 4821».
 * Solo mira el valor que está junto a la palabra que lo nombra. Decir cómo debe ser una contraseña no cuenta.
 */
const word = (alternatives: string): RegExp => new RegExp(`(?<![\\p{L}\\d])(?:${alternatives})(?![\\p{L}\\d])`, 'iu');

const SECRET_NOUN = 'contrase(?:ñ|n)as?|claves?|passwords?|passwd|pwd|passphrases?|passcodes?|pins?|nips?|cvv2?|cvc2?|otp|totp|tokens?|' +
  'credencial(?:es)?|credentials?|api[ _-]?keys?|palabras? secretas?|frases? (?:de paso|semilla|secreta)|' +
  '(?:c[oó]digos?|codes?) (?:de |del )?(?:un solo uso|verificaci[oó]n|seguridad|acceso|confirmaci[oó]n|autorizaci[oó]n|activaci[oó]n|recuperaci[oó]n|sms|respaldo|desbloqueo|entrada)|' +
  '(?:verification|security|access|backup|recovery) codes?';
const NAMES_SECRET = word(SECRET_NOUN);
/** La clave de un producto o de un pedido es su identificador, y una palabra clave no abre nada. */
const NOT_SECRET = /(?<!\p{L})palabras? claves?(?!\p{L})|(?<!\p{L})claves? no (?:permitida|soportada|reconocida|admitida)s?(?!\p{L})|(?<!\p{L})claves? (?:del? |de la |de los |de las )?(?:productos?|art[ií]culos?|pedidos?|cat[aá]logos?|materiales|material|facturas?|sku|inventarios?|pa[ií]s|moneda|categor[ií]as?|registros?|sucursal(?:es)?|primaria|for[aá]nea|m[oó]dulos?)(?!\p{L})/giu;
const TECHNOLOGY = /(?<![\p{L}\d])(?:sha|aes|rsa|md|tls|ssl|oauth|utf|base|bcrypt|argon|http|ipv)[ -]?\d{1,4}(?:\.\d)?(?:id)?(?![\p{L}\d])|(?<![\p{L}\d])(?:2fa|24\/7|3ds?)(?![\p{L}\d])/giu;

const NUMBER = '(?:\\d{1,3}|un[oa]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|veinte|treinta)';
const UNIT = '(?:caracter(?:es)?|car[aá]cter|d[ií]gitos?|cifras?|letras?|n[uú]meros?|s[ií]mbolos?|may[uú]sculas?|min[uú]sculas?|d[ií]as?|horas?|minutos?|segundos?|' +
  'semanas?|mes(?:es)?|a[ñn]os?|intentos?|veces|usos?|usuarios?|cuentas?|sesiones|roles|perfiles|dispositivos?|pasos?|campos?|botones|opciones|' +
  'characters?|chars?|digits?|letters?|numbers?|symbols?|days?|hours?|minutes?|seconds?|months?|attempts?|times?|users?)';
/** «entre 8 y 12 caracteres», «90 días», «máximo 5»: cantidades de una regla, no valores. */
const QUANTITIES = [
  new RegExp(`(?<![\\p{L}\\d])${NUMBER}(?:\\s{0,4}(?:a|y|o|-|to|and|or)\\s{0,4}${NUMBER})?\\s{0,4}(?:%|\\s(?:[\\p{L}]{1,40}(?:es|os|as)\\s)?${UNIT}(?![\\p{L}\\d]))`, 'giu'),
  /(?<!\p{L})(?:m[ií]nim[oa]|m[aá]xim[oa]|al menos|como mucho|hasta|m[aá]s de|menos de|[uú]ltim[oa]s|at least|at most|up to|last)\s{1,4}(?:de\s{1,4})?\d{1,2}(?![\p{L}\d.,-]{0,20}\d)(?!\p{L})/giu,
];

const COPULA = '(?:es|son|era|fue|ser[aá]n?|ser[ií]a|sea|siendo|vale|se llama|cambi[oó] a|is|are|was)';
const AFTER_NOUN = new RegExp(`(?<![\\p{L}\\d])(?:${SECRET_NOUN})(?![\\p{L}\\d])(?:[^.;:=\\n]{0,60}?(?<![\\p{L}\\d])${COPULA}(?![\\p{L}\\d])\\s{0,8}[:=]?|[^.;:=\\n]{0,40}?(?:[:=]|->|→))`, 'giu');
/** «NIP 4821», «la contraseña "girasol"», «Conejo2024! como contraseña». */
const NEXT_TO_NOUN = new RegExp(`(?<![\\p{L}\\d])(?:${SECRET_NOUN})(?![\\p{L}\\d])(?:[*_)]{0,3},?\\s{1,8}|\\s{0,8}\\|\\s{0,8})(?:["«“'\`]([^"»”'\`\\n]{3,60})["»”'\`]|(\\S{3,200}))`, 'giu');
/** «NIP 48 21»: cifras separadas. */
const SPACED_DIGITS = new RegExp(`(?<![\\p{L}\\d])(?:${SECRET_NOUN})\\s{1,8}\\d(?:[\\s.-]{0,3}\\d){3}`, 'iu');
/** «usuario ventas y contraseña girasol»: solo tras esta palabra, porque «token CSRF» o «clave foránea» son corrientes. */
const PASSWORD_WORD = /(?<![\p{L}\d])contrase(?:ñ|n)a\s{1,8}(\p{L}{3,40})(?!\p{L})/giu;
const BEFORE_NOUN = new RegExp(`(?<!\\S)(\\S{4,200})\\s{1,8}(?:como|es (?:el|la|su)|as|is the)\\s{1,8}(?:${SECRET_NOUN})(?![\\p{L}\\d])`, 'giu');

/** Sin acentos ni mayúsculas, conservando la ñ. */
const bare = (value: string): string => value.toLowerCase().normalize('NFD').replace(/(?!\u0303)\p{Mn}/gu, '').normalize('NFC');

/** Palabras con las que se explica cómo funciona un acceso: tras «la contraseña es», no son la contraseña. */
const PLAIN = new Set((
  'obligatorio requerido necesario opcional sensible distinto diferente igual visible invisible oculto privado personal único unico temporal provisional seguro inseguro débil fuerte robusto ' +
  'correcto incorrecto válido inválido valido invalido erróneo erroneo equivocado nuevo antiguo anterior posterior actual viejo mismo compartido numérico alfanumérico secreto confidencial editable ' +
  'modificable configurable aleatorio largo corto vacío vacio inexistente existente incompleto completo parcial propio ajeno principal inicial final maestro primero primer segundo tercero tercer último ' +
  'siguiente correspondiente consecutivo seguido repetido especial simple sencillo complejo común frecuente automático manual interno externo público general gris rojo verde disponible fallido exitoso ' +
  'demás otro ambo ambos mínimo máximo alto bajo baja todo cada alguno algún ninguno ningún varios mucho poco demasiado muy más menos tan tanto solo sólo también tampoco siempre nunca jamás ya aún todavía después antes luego ' +
  'alguien nadie lugar ejemplo mientras cuando cuándo donde dónde como cómo que qué quien quién cual cuál cuanto cuánto si sí no ni pero sino porque aunque salvo excepto incluso además entonces así aquí ahí hoy ' +
  'tras durante hasta desde contra sobre bajo entre hacia ante según mediante vez veces par ' +
  'campo dato parte tipo texto persona usuario cliente empleado administrador supervisor gerente cajero vendedor operador titular responsable equipo empresa visitante invitado ' +
  'correo electrónico email mail teléfono móvil celular sms sistema aplicación app web página sitio portal servidor navegador formulario pantalla ventana módulo sección panel tabla lista columna fila ' +
  'menú botón icono enlace mensaje aviso error alerta notificación etiqueta casilla opción pestaña título logotipo recuadro asterisco punto ojo imagen captcha ' +
  'cuenta sesión google microsoft facebook apple github certificado huella biometría sso directorio registro perfil rol permiso acceso inicio cierre entrada salida ingreso ' +
  'carácter caracteres dígito letra número cifra símbolo signo mayúscula minúscula acento espacio longitud formato patrón valor contenido nombre apellido fecha nacimiento tarjeta compra pago pedido factura producto ' +
  'regla política condición requisito motivo razón decisión respuesta pregunta solicitud intento límite plazo tiempo día hora minuto segundo semana mes año seguridad verificación confirmación recuperación ' +
  'restablecimiento autenticación autorización activación validación caducidad vencimiento bloqueo desbloqueo cambio creación edición responsabilidad riesgo prueba cambio factor paso etapa ' +
  'es son era ser será sea está están estar estado hay ha han haber fue debe deben deber tiene tienen tener puede pueden poder podrá quiere va van ir ve ven ver vista hace hacen hacer hecho sabe dice decir ' +
  'pone poner puesto da dan dar dado sale salen salir viene vuelve vuelven volver elige elegir escrito abierto roto impreso resuelto ' +
  'must should has have can cannot at least characters character digits letters numbers symbols case required mandatory optional hidden masked valid invalid wrong correct incorrect sensitive empty missing expired expires ' +
  'unique encrypted stored sent user users username email account field form screen page message button link login reset change changed shown shows show long short minimum maximum contain contains include includes ' +
  'uppercase lowercase never always after before when if only every days hours minutes attempts times new old same different one two be are was were may will that this it they field via per more less than'
).split(/\s+/).flatMap(item => [item, item.replace(/o$/, 'a')]).map(bare));
/** Artículos y preposiciones: el valor, si lo hay, viene después. */
const SKIPPED = new Set(('el la los las lo un una unos unas del al su sus este esta estos estas ese esa esos esas cada cualquier dicho dicha the his her its their any each ' +
  'de por para sin sobre desde hacia contra entre bajo ante of for without by from a en y e o u con se le les me te nos segun mediante in on to and or not with your is').split(' '));
const VERB = new RegExp('^(?:re|des|in|pre)?(?:' +
  'cambi|caduc|caduqu|busqu|public|dej|bloque|desbloque|mostr|muestr|pid|ped|exig|envi|recib|guard|cifr|descifr|encript|enmascar|tap|valid|verific|comprueb|comprob|establec|restablec|recuper|olvid|registr|cre|asign|gener|acept|rechaz|' +
  'permit|oblig|solicit|ingres|introduc|introduzc|escrib|tecle|digit|confirm|coincid|repit|repet|utiliz|us|abr|cierr|cerr|inici|termin|venc|venz|expir|dur|sirv|serv|funcion|falt|fall|aparec|oculta?|visualiz|' +
  'indic|avis|notific|inform|devuelv|devolv|regres|redirig|llev|requier|requer|necesit|incluy|inclu|contien|conten|conteng|empiez|empez|comienz|acab|distingu|diferenci|compart|copi|peg|borr|elimin|modific|edit|' +
  'actualiz|renuev|renov|configur|activ|desactiv|habilit|intent|proteg|almacen|consult|revis|filtr|busc|seleccion|puls|aplic|compar|cumpl|super|exced|alcanz|lleg|entr|acced|qued|sigu|segu|exist|mantien|manten|' +
  'conserv|pierd|perd|limit|restring|denieg|deneg|autoriz|conced|revoc|identific|autentic|consider|corresp|corrig|anul|cancel|continu|complet|rellen|deposit|imprim|export|carg|toc|esper|supon|present|ofrec|' +
  'avanz|detect|encuentr|encontr|consist|relacion|vincul|asoci|depend|reenvi|obtien|obten|entreg|comunic|registr|expon|transmit|viaj|pas|agot|sustitu|sustituy|asegur|garantiz|combin|bas|necesit|tard|ocurr|suced|sugier|suger|resalt|marc|copi|peg|coloc|adjunt|explic|recuerd|record|comport|trat|represent|gestion|administr|control|elig|escog|separ|corresp|inclu|admit|acumul|reinici|deleg|audit' +
  ')(?:[aeo]|io|[ae]n|[aei]r|[aei]ra?n?|[aei]ria?n?|[aei]d[ao]s?|[ai]?e?ndo|[aei]mos|aron|ieron|ia?n?|ia?ba?n?|aba?n?|[aei](?:r|ndo|endo)(?:se)?(?:l[aoe]s?)?)(?:se)?$', 'u');
const BRAND = /^(?:GitHub|GitLab|LinkedIn|YouTube|WhatsApp|PayPal|JavaScript|TypeScript|OAuth|OpenID|iCloud|iPhone|iPad|iOS|macOS|OneDrive|SharePoint|LocalStorage|SessionStorage|JWT|CSRF|API)$/i;

const trim = (token: string): string => token.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');

function isPlainWord(token: string): boolean {
  const value = bare(trim(token));
  return value === '' || PLAIN.has(value) || (value.length > 3 && value.endsWith('s') && (PLAIN.has(value.slice(0, -1)) || PLAIN.has(value.slice(0, -2)))) ||
    VERB.test(value) || (value.length > 7 && value.endsWith('mente')) || BRAND.test(value) || NAMES_SECRET.test(value);
}

/** Con cifras, con signos dentro o con mayúsculas en medio: escrito como un valor, no como una palabra. */
function looksLikeValue(raw: string): boolean {
  const token = raw.replace(/^[("'«“‘`¿¡[{*_]+|[)"'»”’`.,;:?\]}*_]+$/gu, '');
  if (token === '' || token.startsWith('<') || token.startsWith('REDACTED')) return false;
  if (/\d/.test(token)) return true;
  if (!/\p{L}/u.test(token)) return false;
  return /[@#$%^&+=~|\\]|!\S/.test(token) || (/\p{Ll}\p{Lu}/u.test(token) && !BRAND.test(token));
}

/** Primera palabra con contenido tras `at`: la que ocuparía un secreto. */
function nextWord(text: string, at: number): string | undefined {
  for (const [token] of text.slice(at, at + 200).matchAll(/\S+/gu)) {
    const value = bare(trim(token));
    if (value !== '' && !SKIPPED.has(value)) return token;
    if (/[.;]$/.test(token)) return undefined;
  }
  return undefined;
}

function sentenceCarriesSecret(sentence: string): boolean {
  if (!NAMES_SECRET.test(sentence)) return false;
  const text = [NOT_SECRET, TECHNOLOGY, ...QUANTITIES].reduce((rest, pattern) => rest.replace(pattern, ' '), sentence)
    .replaceAll('[REDACTED]', ' ');
  for (const match of text.matchAll(AFTER_NOUN)) {
    const next = nextWord(text, match.index + match[0].length);
    if (next !== undefined && !next.startsWith('<') && !isPlainWord(next)) return true;
  }
  for (const [, quoted, token] of text.matchAll(NEXT_TO_NOUN)) {
    if (quoted !== undefined ? !quoted.split(' ').every(isPlainWord) : looksLikeValue(token ?? '')) return true;
  }
  if (SPACED_DIGITS.test(text) || [...text.matchAll(PASSWORD_WORD)].some(([, token = '']) => !SKIPPED.has(bare(token)) && !isPlainWord(token))) return true;
  return [...text.matchAll(BEFORE_NOUN)].some(([, token = '']) => looksLikeValue(token));
}

/** Tramo de un texto, `[inicio, fin)`. */
export type Range = readonly [start: number, end: number];

/** Frases de un texto, sin los espacios que las separan. Terminan en un salto de línea o en un punto seguido de espacio. */
export function* sentencesOf(text: string): Generator<Range> {
  const limit = /\r?\n|\.(?=\s)|$/g;
  const content = /\S/g;
  for (let from = 0; from < text.length;) {
    content.lastIndex = from;
    const start = content.exec(text)?.index;
    if (start === undefined) return;
    limit.lastIndex = start;
    const stop = limit.exec(text);
    const end = (stop?.index ?? text.length) + (stop?.[0] === '.' ? 1 : 0);
    yield [start, end];
    from = end;
  }
}

/** Frases del texto que cuentan un secreto. El texto debe venir en NFC. */
export function* describedSecrets(text: string): Generator<Range> {
  if (!NAMES_SECRET.test(text)) return;
  for (const sentence of sentencesOf(text)) {
    if (sentenceCarriesSecret(text.slice(...sentence))) yield sentence;
  }
}
