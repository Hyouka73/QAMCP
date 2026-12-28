/**
 * Decide si un texto libre lleva una contraseña, un NIP, un código o un acceso con su valor. Ante la duda dice que sí:
 * perder una frase es barato y guardar un secreto no. Decir cómo debe ser una contraseña, sin dar ninguna, sí vale.
 */
const word = (alternatives: string) => new RegExp(`(?<![\\p{L}\\d])(?:${alternatives})(?![\\p{L}\\d])`, 'iu');

/** Aquí una palabra normal ya puede ser el secreto. */
const SECRET_NOUN = 'contrase(?:ñ|n)as?|claves?|passwords?|passwd|pass|pwd|passphrases?|passcodes?|pins?|nips?|cvv2?|cvc2?|csc|otp|totp|tokens?|secretos?|secrets?|' +
  'preguntas? (?:secretas?|de seguridad)|credencial(?:es)?|credentials?|api[ _-]?keys?|llaves?|palabras? (?:clave|secreta)|frases? (?:de paso|semilla|secreta)|semillas?|' +
  '(?:c[oó]digos?|codes?) (?:de |del )?(?:un solo uso|verificaci[oó]n|seguridad|acceso|confirmaci[oó]n|autorizaci[oó]n|activaci[oó]n|recuperaci[oó]n|sms|respaldo|desbloqueo|entrada)|' +
  '(?:verification|security|access|backup|recovery) codes?';
const STRONG = word(SECRET_NOUN);
/** Aquí solo cuenta algo con forma de valor: una cifra larga o una mezcla de signos. */
const WEAK = word('c[oó]digos?|codes?|accesos?|access|acced\\p{L}*|entra|entran|entrar|entras|entre|ingres[ao]\\p{L}*|log[ -]?in|sign[ -]?in|logue\\p{L}*|' +
  'inicia\\p{L}* (?:de )?sesi[oó]n|sesi[oó]n|autentic\\p{L}*|usuarios?|users?|usernames?|cuentas?|2fa|mfa');
/** Códigos que no abren nada. */
const PUBLIC_CODE = /(?<!\p{L})(?:c[oó]digos?|codes?|estados?|status|errores|error|http)\s+(?:(?:de|del|http|error|errores|estado|respuesta|status)\s+)*[1-5]\d\d(?!\d)|(?<!\p{L})c[oó]digos? (?:postal(?:es)?|de (?:barras|producto|pa[ií]s|moneda|[aá]rea|cliente|art[ií]culo))(?!\p{L})(?:\s+(?:es\s+)?[\d-]{1,14}(?![\p{L}\d]))?/giu;
const TECH = /(?<![\p{L}\d])(?:sha|aes|rsa|md|tls|ssl|oauth|utf|base|bcrypt|argon|http|ipv)[ -]?\d{1,4}(?:\.\d)?(?:id)?(?![\p{L}\d])|(?<![\p{L}\d])(?:2fa|2sv|24\/7|3ds?)(?![\p{L}\d])/giu;

const NUMBER = '(?:\\d{1,3}|un[oa]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|veinte|treinta)';
const UNIT = '(?:caracter(?:es)?|car[aá]cter|d[ií]gitos?|cifras?|letras?|n[uú]meros?|s[ií]mbolos?|may[uú]sculas?|min[uú]sculas?|d[ií]as?|horas?|minutos?|segundos?|' +
  'semanas?|mes(?:es)?|a[ñn]os?|intentos?|veces|usos?|usuarios?|cuentas?|sesiones|roles|perfiles|dispositivos?|pasos?|campos?|botones|opciones|' +
  'characters?|chars?|digits?|letters?|numbers?|symbols?|days?|hours?|minutes?|seconds?|months?|attempts?|times?|users?)';
/** «entre 8 y 12 caracteres», «90 días», «máximo 5», «las últimas 3»: cantidades de una regla, no valores. */
const QUANTITIES = [
  new RegExp(`(?<![\\p{L}\\d])${NUMBER}(?:\\s*(?:a|y|o|-|to|and|or)\\s*${NUMBER})?\\s*(?:%|\\s(?:[\\p{L}]+(?:es|os|as)\\s)?${UNIT}(?![\\p{L}\\d]))`, 'giu'),
  /(?<!\p{L})(?:m[ií]nim[oa]|m[aá]xim[oa]|al menos|como mucho|hasta|m[aá]s de|menos de|[uú]ltim[oa]s|at least|at most|up to|last|pasos?|nivel|fase|versi[oó]n|opci[oó]n|p[aá]gina|secci[oó]n)\s+(?:de\s+)?\d{1,2}(?![\p{L}\d.,-]*\d)(?!\p{L})/giu,
];

/** Sin acentos ni mayúsculas, conservando la ñ. */
const bare = (value: string) => value.toLowerCase().normalize('NFD').replace(/(?!\u0303)\p{Mn}/gu, '').normalize('NFC');

/**
 * Vocabulario con el que se explica cómo funciona un acceso. En una frase que habla de un secreto, una palabra suelta
 * que no está aquí puede ser el secreto: «usa la clave girasol».
 */
const PLAIN = new Set((
  'obligatorio requerido necesario opcional sensible distinto diferente igual visible invisible oculto privado personal único unico temporal provisional seguro inseguro débil fuerte robusto ' +
  'correcto incorrecto válido inválido valido invalido erróneo erroneo equivocado nuevo antiguo anterior posterior actual viejo mismo compartido numérico alfanumérico secreto confidencial editable ' +
  'modificable configurable aleatorio largo corto vacío vacio inexistente existente incompleto completo parcial propio ajeno principal inicial final maestro primero primer segundo tercero tercer último ' +
  'siguiente correspondiente consecutivo seguido repetido especial simple sencillo complejo común frecuente automático manual interno externo público general gris rojo verde disponible fallido exitoso ' +
  'demás otro ambo ambos mínimo máximo alto bajo baja todo cada alguno algún ninguno ningún varios mucho poco demasiado muy más menos tan tanto solo sólo también tampoco siempre nunca jamás ya aún todavía después antes luego ' +
  'alguien nadie lugar ejemplo mientras cuando cuándo donde dónde como cómo que qué quien quién cual cuál cuanto cuánto si sí no ni pero sino porque aunque salvo excepto incluso además entonces así aquí ahí hoy ' +
  'tras durante hasta desde contra sobre bajo entre hacia ante según mediante vez veces par ' +
  'campo dato parte tipo texto persona usuario cliente empleado administrador admin supervisor gerente cajero vendedor operador titular responsable equipo empresa visitante invitado ' +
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
const DETERMINERS = 'el la los las lo un una unos unas del al su sus este esta estos estas ese esa esos esas cada otro otra otros otras cualquier ningún ninguna algún alguna dicho dicha the his her its their any each'.split(' ').map(bare);
const PREPOSITIONS = 'de por para sin sobre desde hacia contra entre bajo ante of for without by from'.split(' ');
const SKIP = new Set([...DETERMINERS, ...PREPOSITIONS, ...'a en y e o u con se le les me te nos segun mediante in on to and or not with your is'.split(' ')]);
/** Tras un artículo o «de» va aquello de lo que se habla; el valor de un secreto se dice sin artículo. */
const INTRODUCES_NOUN = new Set([...DETERMINERS, ...PREPOSITIONS]);
const VERB = new RegExp('^(?:re|des|in|pre)?(?:' +
  'cambi|caduc|caduqu|busqu|public|dej|bloque|desbloque|mostr|muestr|pid|ped|exig|envi|recib|guard|cifr|descifr|encript|enmascar|tap|valid|verific|comprueb|comprob|establec|restablec|recuper|olvid|registr|cre|asign|gener|acept|rechaz|' +
  'permit|oblig|solicit|ingres|introduc|introduzc|escrib|tecle|digit|confirm|coincid|repit|repet|utiliz|us|abr|cierr|cerr|inici|termin|venc|venz|expir|dur|sirv|serv|funcion|falt|fall|aparec|oculta?|visualiz|' +
  'indic|avis|notific|inform|devuelv|devolv|regres|redirig|llev|requier|requer|necesit|incluy|inclu|contien|conten|conteng|empiez|empez|comienz|acab|distingu|diferenci|compart|copi|peg|borr|elimin|modific|edit|' +
  'actualiz|renuev|renov|configur|activ|desactiv|habilit|intent|proteg|almacen|consult|revis|filtr|busc|seleccion|puls|aplic|compar|cumpl|super|exced|alcanz|lleg|entr|acced|qued|sigu|segu|exist|mantien|manten|' +
  'conserv|pierd|perd|limit|restring|denieg|deneg|autoriz|conced|revoc|identific|autentic|consider|corresp|corrig|anul|cancel|continu|complet|rellen|deposit|imprim|export|carg|toc|esper|supon|present|ofrec|' +
  'avanz|detect|encuentr|encontr|consist|relacion|vincul|asoci|depend|reenvi|obtien|obten|entreg|comunic|registr|expon|transmit|viaj|pas|agot|sustitu|sustituy|asegur|garantiz|combin|bas|necesit|tard|ocurr|suced|sugier|suger|resalt|marc|copi|peg|coloc|adjunt|explic|recuerd|record|comport|trat|represent|gestion|administr|control|elig|escog|separ|corresp|inclu|admit|acumul|reinici|deleg|audit' +
  ')(?:[aeo]|io|[ae]n|[aei]r|[aei]ra?n?|[aei]ria?n?|[aei]d[ao]s?|[ai]?e?ndo|[aei]mos|aron|ieron|ia?n?|ia?ba?n?|aba?n?|[aei](?:r|ndo|endo)(?:se)?(?:l[aoe]s?)?)(?:se)?$', 'u');

const NAMES_OF_SCREEN = /(?:bot[oó]n|mensaje|enlace|campo|pantalla|t[ií]tulo|texto|etiqueta|opci[oó]n|men[uú]|aviso|pestaña|secci[oó]n|llamad[oa]|dice|muestra|error|casilla|p[aá]gina|button|message|link|field|label|says|shows)\s*(?:de\s+\p{L}+\s*)?[:,]?\s*$/iu;
const BRAND = /^(?:GitHub|GitLab|LinkedIn|YouTube|WhatsApp|PayPal|JavaScript|TypeScript|OAuth|OpenID|iCloud|iPhone|iPad|iOS|macOS|LastPass|OneDrive|SharePoint|eBay|McAfee|LocalStorage|SessionStorage)$/i;

const trim = (token: string) => token.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');
const known = (value: string) => PLAIN.has(value) || (value.length > 3 && /s$/.test(value) && (PLAIN.has(value.slice(0, -1)) || PLAIN.has(value.slice(0, -2)))) ||
  VERB.test(value) || (value.length > 7 && value.endsWith('mente'));
const plain = (token: string) => {
  const value = bare(trim(token));
  return value === '' || SKIP.has(value) || known(value) || BRAND.test(value) || STRONG.test(value) || WEAK.test(value);
};

/** Letras, cifras y signos juntos: tiene forma de contraseña aunque la frase no la nombre. */
const looksGenerated = (token: string) => token.length >= 6 && /\p{L}/u.test(token) && /\d/.test(token) && /[!@#$%^&*+=~?¿¡|\\]/.test(token);

/** Un valor escrito entero: con cifras, con signos dentro o con mayúsculas en medio. */
function looksLikeValue(raw: string, strong: boolean): boolean {
  const token = raw.replace(/^[("'«“‘`¿¡[{]+|[)"'»”’`.,;:?\]}]+$/gu, '');
  if (!token || /^(?:\d{1,2}:\d\d|y\/o|and\/or)$/i.test(token)) return false;
  if (/\d/.test(token)) return strong || token.replace(/\D/g, '').length >= 3 || /\p{L}/u.test(token);
  const inner = token.replace(/^¡/, '').replace(/!$/, '');
  if (/\p{L}/u.test(inner) && /[!@#$%^&*+=~|\\<>]/.test(inner)) return true;
  if (!/\p{L}/u.test(inner)) return strong && inner.length >= 4 && /[!@#$%^&*+=~|]/.test(inner);
  return strong && (/\p{Ll}\p{Lu}/u.test(inner) && !BRAND.test(inner) || /\p{L}_\p{L}/u.test(inner));
}

/** Primera palabra con contenido tras `at`; la que un secreto ocuparía. */
function nextWord(text: string, at: number): string | undefined {
  for (const [token] of text.slice(at).matchAll(/\S+/gu)) {
    const value = bare(trim(token));
    if (value && !SKIP.has(value)) return token;
    if (/[.;]$/.test(token)) return undefined;
  }
  return undefined;
}

const COPULA = '(?:es|son|era|fue|ser[aá]n?|ser[ií]a|sea|is|are|was)';
const AFTER_NOUN = new RegExp(`(?<![\\p{L}\\d])(?:${SECRET_NOUN})(?![\\p{L}\\d])(?:[^.;:=\\n]{0,60}?(?<![\\p{L}\\d])${COPULA}(?![\\p{L}\\d])\\s*[:=]?|[^.;:=\\n]{0,40}?(?:[:=]|->|→))`, 'giu');
/** «entra con ana y girasol»: usuario y contraseña sin nombrarlos. */
const LOGIN_PAIR = /(?<!\p{L})(?:entr[ae]\p{L}*|acced\p{L}*|ingres\p{L}*|logue\p{L}*|autentic\p{L}*|sesión|log in|sign in|login|accesos?|access)\s*(?:\s(?:con|with|as)\s|:)\s*(\S+?)\s*(?:,|\/|:|\s(?:y|e|and|con|with)\s)\s*(\S+)/giu;

function plainWordSecret(text: string): boolean {
  for (const match of text.matchAll(AFTER_NOUN)) {
    const next = nextWord(text, match.index + match[0].length);
    if (next !== undefined && !plain(next)) return true;
  }
  // Una palabra desconocida y sin artículo: «la clave girasol», «pon girasol en la contraseña».
  let before = '';
  return text.split(/[\s/|]+/u).some(token => {
    const suspicious = !plain(token) && !INTRODUCES_NOUN.has(before);
    before = bare(trim(token)) || token;
    return suspicious;
  });
}

export function carriesCredential(value: string): boolean {
  const original = value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ')
    .replace(/[^\s:=,;<>()"']+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/gu, 'correo').replace(/\[(?:DATO PERSONAL|REDACTED\w*)\]/g, 'dato');
  const text = QUANTITIES.reduce((rest, pattern) => rest.replace(pattern, ' '), original.replace(PUBLIC_CODE, ' ').replace(TECH, ' '));
  const tokens = text.split(/[\s,;]+/u);
  if (tokens.some(token => looksGenerated(trim(token) === '' ? '' : token))) return true;
  const strong = STRONG.test(original);
  if (!strong && !WEAK.test(original)) return false;
  // Una lista de signos permitidos no es una contraseña.
  const signs = /(?:s[ií]mbolo|signo|especial|symbol|special)/iu.test(original);
  if (tokens.some(token => !(signs && !/[\p{L}\d]/u.test(token)) && looksLikeValue(token, strong))) return true;
  // Cifras separadas: «48 21», «4-8-2-1».
  if (/(?<!\d)\d(?:[\s.-]*\d){3,}(?!\d)/.test(text)) return true;
  if ([...text.matchAll(LOGIN_PAIR)].some(match => !plain(match[2]))) return true;
  if (!strong) return false;
  let unquoted = text;
  for (const match of original.matchAll(/["«“'`‘]([^"»”'`’]{3,60})["»”'`’]/gu)) {
    if (!NAMES_OF_SCREEN.test(original.slice(0, match.index)) && !match[1].split(' ').every(plain)) return true;
    unquoted = unquoted.replace(match[0], ' ');
  }
  return plainWordSecret(unquoted);
}

const fold = (value: string) => value.normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase();

/** Compara con secretos ya guardados. Solo dice sí o no: el secreto no sale de aquí. */
export function containsKnownSecret(value: string, secrets: readonly string[]): boolean {
  const text = fold(value);
  const compact = text.replace(/\s/gu, '');
  return secrets.some(secret => {
    const known = fold(secret).trim();
    if (known.length < 4) return false;
    // Una contraseña que es una palabra solo cuenta entera; así «pedido» no tapa «pedidos».
    if (/^\p{L}+$/u.test(known)) return text.split(/[^\p{L}]+/u).includes(known);
    return text.includes(known) || compact.includes(known.replace(/\s/gu, ''));
  });
}
