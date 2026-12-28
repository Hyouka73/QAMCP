/**
 * Decide si un texto libre lleva una contraseña, un NIP, un código o un acceso con su valor. Ante la duda dice que sí:
 * perder una frase es barato y guardar un secreto no. Decir cómo debe ser una contraseña, sin dar ninguna, sí vale.
 * Es el único detector de QAP: decide qué se guarda y qué se oculta al mostrarlo.
 */
import { BUSINESS_CODE } from './business-code.js';
import { secretMatches, type Range } from './secret-shapes.js';

const word = (alternatives: string) => new RegExp(`(?<![\\p{L}\\d])(?:${alternatives})(?![\\p{L}\\d])`, 'iu');

/** «la contra es volcan». «contra» es también una preposición y parte de «contra cuenta», «en su contra» o «la contra de la póliza». */
const SHORT_NOUN = '(?:(?<=(?<!\\p{L})(?<!(?<!\\p{L})(?:en|a) )(?:la|las|mi|mis|tu|tus|su|sus|una|cuya|nueva|misma)\\s)contras?|(?<=(?:^|usuario|user|[,;/(]|\\sy)\\s*)contra(?=\\s*[:=]))' +
  '(?!\\s*-?(?:(?:de (?:la |los |las )?|del )?(?:p[oó]lizas?|asientos?|movimientos?|cargos?|abonos?|partidas?)|parte|cuentas?|ofertas?|propuestas?|entregas?|cara|recibos?|garant[ií]as?|demandas?|[oó]rden|valor|natura)(?!\\p{L}))';
/** Aquí una palabra normal ya puede ser el secreto. */
const SECRET_NOUN = SHORT_NOUN + '|contra(?:s|c)e(?:ñ|n|ni)as?|claves?|pass?words?|passwo?rd|pass?wd|passw?|p?a?sswd|ps?wd|psw|passphrases?|passcodes?|pins?|nips?|cvv2?|cvc2?|csc|otp|totp|tokens?|secret[oa]s?|secrets?|' +
  'preguntas? (?:secretas?|de seguridad)|credencial(?:es)?|credentials?|api[ _-]?keys?|llaves?|palabras? (?:clave|secreta)|frases? (?:de paso|semilla|secreta)|semillas?|' +
  '(?:c[oó]digos?|codes?) (?:de |del )?(?:un solo uso|verificaci[oó]n|seguridad|acceso|confirmaci[oó]n|autorizaci[oó]n|activaci[oó]n|recuperaci[oó]n|sms|respaldo|desbloqueo|entrada)|' +
  '(?:verification|security|access|backup|recovery) codes?';
const STRONG = word(SECRET_NOUN);
/** Aquí solo cuenta algo con forma de valor: una cifra larga o una mezcla de signos. */
const WEAK = word('abr[eai]\\p{L}* (?:el|la|su) (?:sistema|aplicaci[oó]n|app|programa|portal)|c[oó]digos?|codes?|accesos?|access|acced\\p{L}*|entra|entran|entrar|entras|ingres[ao]\\p{L}*|log[ -]?in|sign[ -]?in|logue\\p{L}*|' +
  'inicia\\p{L}* (?:de )?sesi[oó]n|sesi[oó]n|autentic\\p{L}*|desbloque\\p{L}*|unlock\\p{L}*|2fa|mfa');
/** Nombran a alguien o una cuenta del negocio: una cifra a su lado es un folio o un saldo, no un acceso. */
const HOLDER = word('usuarios?|users?|usernames?|cuentas?');
/** Importes y números de negocio. */
const MONEY = /\$\s?\d+(?:,\d{3})*(?:\.\d+)?|(?<![\p{L}\d.,])\d+(?:,\d{3})*(?:[.,]\d+)?\s?(?:%|pesos?|d[oó]lares|euros?|mxn|usd|eur|udis?)(?!\p{L})/giu;
/** Junto a un secreto con nombre no se descartan: «el NIP de la caja 7391». */
const BUSINESS_NUMBERS = [
  /(?<![\p{L}\d.,])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\d,])/gu,
  /(?<!\p{L})(?:folios?|montos?|importes?|saldos?|totales|total|cuentas?(?: (?:contable|eje|clabe|bancaria|puente|concentradora|origen|destino|de (?:cheques|orden|resultados|balance|mayor|gastos|ingresos|activo|pasivo)))?|subcuentas?|p[oó]lizas?|contratos?|cr[eé]ditos?|pr[eé]stamos?|pagar[eé]s?|facturas?|referencias?|pedidos?|[oó]rden(?:es)?|art[ií]culos?|cl[aá]usulas?|reportes?|clientes?|sucursal(?:es)?|cajas?|puertos?|ley|norma|circular|anexo|(?:mayor|menor|igual|superior|inferior)(?:es)? (?:o igual )?(?:a|que|de))\s+(?:n[uú]mero |no\. |n[.º°] |# ?)?\d[\d.,-]*(?![\p{L}\d])/giu,
];
/** Códigos que no abren nada. */
const PUBLIC_CODE = /(?<!\p{L})(?:c[oó]digos?|codes?|estados?|status|errores|error|http)\s+(?:(?:de|del|http|error|errores|estado|respuesta|status)\s+)*[1-5]\d\d(?!\d)|(?<!\p{L})c[oó]digos? (?:postal(?:es)?|de (?:barras|producto|pa[ií]s|moneda|[aá]rea|cliente|art[ií]culo))(?!\p{L})(?:\s+(?:es\s+)?[\d-]{1,14}(?![\p{L}\d]))?/giu;
/** Las herramientas de QAP y sus sesiones de trabajo. */
const QAP_NAME = /(?<![\p{L}\d_])(?:qap_[a-z_]{1,40}|session[_-][\da-z]{1,16})(?![\p{L}\d_-])/gu;
/** Identificador de un caso o de una exploración con su versión, como aparecen en el formulario de aprobación. */
const CASE_ID = /(?<![\da-z-])(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|drev-[\da-f]{6,64})(?:@v?\d{1,6})?(?![\da-z-])/giu;
/** «más de 2000 claves»: las de un archivo. */
const KEY_COUNT = /(?<![\p{L}\d])\d{1,9} claves(?!\p{L})/giu;
/** Un aviso sobre el nombre de un campo: «palabra clave no soportada: format». */
const UNKNOWN_KEYWORD = /(?<!\p{L})(?:palabras? )?claves? no (?:permitida|soportada|reconocida|admitida)s?:\s?[\w-]+/giu;
/** `input[type="password"]`: señala un campo, no dice su valor. */
const CSS_ATTRIBUTE = /\[(?:type|name|id|for|role|placeholder|autocomplete|data-[\w-]+|aria-[\w-]+)[~|^$*]?=(["']?)[^"'\]\n]{0,80}\1\](?::{1,2}[\w-]+)*/giu;
const TECH = /(?<![\p{L}\d])(?:sha|aes|rsa|md|tls|ssl|oauth|utf|base|bcrypt|argon|http|ipv)[ -]?\d{1,4}(?:\.\d)?(?:id)?(?![\p{L}\d])|(?<![\p{L}\d])(?:2fa|2sv|24\/7|3ds?|pin[ -]?pads?)(?![\p{L}\d])/giu;

const NUMBER = '(?:\\d{1,3}|un[oa]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|veinte|treinta)';
const UNIT = '(?:caracter(?:es)?|car[aá]cter|d[ií]gitos?|cifras?|letras?|n[uú]meros?|s[ií]mbolos?|may[uú]sculas?|min[uú]sculas?|d[ií]as?|horas?|minutos?|segundos?|' +
  'semanas?|mes(?:es)?|a[ñn]os?|intentos?|veces|usos?|usuarios?|cuentas?|sesiones|roles|perfiles|dispositivos?|pasos?|campos?|botones|opciones|posiciones|pagos|cuotas|' +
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
  'foránea primaria bearer jwt csrf refresh hash hasheada saml ldap openid oauth api rest backend frontend cookie cabecera header variable entorno ' +
  'sucursal banco cajero caja tesorería tesorero contabilidad contador cartera cobranza crédito débito préstamo pagaré aval garantía saldo monto importe interés intereses moratorio ordinario tasa plazo amortización ' +
  'dispersión transferencia abono cargo depósito retiro comisión póliza contrato expediente buró analista auditor auditoría cumplimiento operación transacción movimiento folio referencia rastreo concepto moneda peso ' +
  'clabe spei cfdi sat rfc curp banxico cnbv fiscal bancario financiero contable automático digital físico plástico terminal ventanilla kiosco domicilio solicitante beneficiario acreditado deudor socio promotor ejecutivo asesor ' +
  'director jefe dueño representante notario proveedor tercero receptor emisor remitente destinatario horario laboral turno jornada oficina corte cierre arqueo comprobante recibo estado reporte informe consulta catálogo ' +
  'dispositivo aparato computadora tableta teclado cámara llamada llamar centro atención soporte mesa ayuda manera modo caso situación vía medio canal copia archivo documento papel sobre físicamente personalmente ' +
  'momento instante semanal mensual anual diario vigente vigencia activo inactivo pendiente vencido cancelado liquidado vencimiento proceso procedimiento flujo trámite firma electrónico token banca línea móvil ' +
  // Con las que habla QAP en sus propios avisos.
  'qap chat workspace carpeta proyecto host local global visor almacén json windows manager keychain vault operation failed diálogo acción orden ruta tamaño puro propuesta junto dos nada ahora ' +
  'dio supo pudo fueron desconocido parece lee leas escribas auth ' +
  'uppercase lowercase never always after before when if only every days hours minutes attempts times new old same different one two be are was were may will that this it they field via per more less than'
).split(/\s+/).flatMap(item => [item, item.replace(/o$/, 'a')]).map(bare));
const DETERMINERS = 'el la los las lo un una unos unas del al su sus este esta estos estas ese esa esos esas cada otro otra otros otras cualquier ningún ninguna algún alguna dicho dicha the his her its their any each'.split(' ').map(bare);
const PREPOSITIONS = 'de por para sin sobre desde hacia contra entre bajo ante of for without by from'.split(' ');
const SKIP = new Set([...DETERMINERS, ...PREPOSITIONS, ...'en a y e o u con se le les me te nos segun mediante in on to and or not with your is'.split(' ')]);
/** Tras un artículo o «de» va aquello de lo que se habla; el valor de un secreto se dice sin artículo. */
const INTRODUCES_NOUN = new Set([...DETERMINERS, ...PREPOSITIONS, 'en', 'in']);
/** «vencimiento», «disponibilidad»: nombres abstractos, no palabras que alguien elija como secreto. */
const ABSTRACT = /^\p{L}{4,}(?:ci[oó]n|ciones|si[oó]n|siones|dad|dades|mientos?|[ae]ncias?|[ai]bles?)$/u;
const VERB = new RegExp('^(?:re|des|in|pre)?(?:' +
  'cambi|caduc|caduqu|busqu|public|dej|bloque|desbloque|mostr|muestr|pid|ped|exig|envi|recib|guard|cifr|descifr|encript|enmascar|tap|valid|verific|comprueb|comprob|establec|restablec|recuper|olvid|registr|cre|asign|gener|acept|rechaz|' +
  'permit|oblig|solicit|ingres|introduc|introduzc|escrib|tecle|digit|confirm|coincid|repit|repet|utiliz|us|abr|cierr|cerr|inici|termin|venc|venz|expir|dur|sirv|serv|funcion|falt|fall|aparec|oculta?|visualiz|' +
  'indic|avis|notific|inform|devuelv|devolv|regres|redirig|llev|requier|requer|necesit|incluy|inclu|contien|conten|conteng|empiez|empez|comienz|acab|distingu|diferenci|compart|copi|peg|borr|elimin|modific|edit|' +
  'actualiz|renuev|renov|configur|activ|desactiv|habilit|intent|proteg|almacen|consult|revis|filtr|busc|seleccion|puls|aplic|compar|cumpl|super|exced|alcanz|lleg|entr|acced|qued|sigu|segu|exist|mantien|manten|' +
  'conserv|pierd|perd|limit|restring|denieg|deneg|autoriz|conced|revoc|identific|autentic|consider|corresp|corrig|anul|cancel|continu|complet|rellen|deposit|imprim|export|carg|toc|esper|supon|present|ofrec|' +
  'avanz|detect|encuentr|encontr|consist|relacion|vincul|asoci|depend|reenvi|obtien|obten|entreg|comunic|registr|expon|transmit|viaj|pas|agot|sustitu|sustituy|asegur|garantiz|combin|bas|necesit|tard|ocurr|suced|sugier|suger|resalt|marc|copi|peg|coloc|adjunt|explic|recuerd|record|comport|trat|represent|gestion|administr|control|elig|escog|separ|corresp|inclu|admit|acumul|reinici|deleg|audit|respond|pregunt|permanec|vuelv|analiz|omit|aprovision' +
  ')(?:[aeo]|io|[ae]n|[aei]r|[aei]ra?n?|[aei]ria?n?|[aei]d[ao]s?|[ai]?e?ndo|[aei]mos|aron|ieron|ia?n?|ia?ba?n?|aba?n?|[aei](?:r|ndo|endo)(?:se)?(?:l[aoe]s?)?|[ae]l[ao]s?)(?:se)?$', 'u');

const NAMES_OF_SCREEN = /(?:bot[oó]n|mensaje|enlace|campo|pantalla|t[ií]tulo|texto|etiqueta|opci[oó]n|men[uú]|aviso|pestaña|secci[oó]n|llamad[oa]|dice|muestra|error|casilla|p[aá]gina|button|message|link|field|label|says|shows)\s*(?:de\s+\p{L}+\s*)?[:,]?\s*$/iu;
const BRAND = /^(?:GitHub|GitLab|LinkedIn|YouTube|WhatsApp|PayPal|JavaScript|TypeScript|OAuth|OpenID|iCloud|iPhone|iPad|iOS|macOS|LastPass|OneDrive|SharePoint|eBay|McAfee|LocalStorage|SessionStorage)$/i;

const trim = (token: string) => token.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');
const known = (value: string) => PLAIN.has(value) || (value.length > 3 && /s$/.test(value) && (PLAIN.has(value.slice(0, -1)) || PLAIN.has(value.slice(0, -2)))) ||
  VERB.test(value) || ABSTRACT.test(value) || (value.length > 7 && value.endsWith('mente'));
const plain = (token: string) => {
  const value = bare(trim(token));
  return value === '' || SKIP.has(value) || known(value) || BRAND.test(value) || STRONG.test(value) || WEAK.test(value) || HOLDER.test(value);
};

/** Letras, cifras y signos juntos: tiene forma de contraseña aunque la frase no la nombre. */
const looksGenerated = (raw: string, token = raw.replace(/^[¿¡(]+|[?),.;:]+$/gu, '')) => token.length >= 6 && /\p{L}/u.test(token) && /\d/.test(token) && /[!@#$%^&*+=~?¿¡|\\]/.test(token) && !/^(?:[\p{L}.\d]+\+|[\p{L}_]+=)\d+$/u.test(token);
/** Una etiqueta HTML entera, con sus atributos, no es una contraseña. */
const TAG = /<[a-z][^<>\n]{0,200}>/giu;

/** Un valor escrito entero: con cifras, con signos dentro o con mayúsculas en medio. */
function looksLikeValue(raw: string, strong: boolean): boolean {
  const token = raw.replace(/^[("'«“‘`¿¡[{]+|[)"'»”’`.,;:?\]}]+$/gu, '');
  if (!token || /^(?:\d{1,2}:\d\d|y\/o|and\/or)$/i.test(token)) return false;
  // «ORD-101» o «B2B» no abren nada si la frase no nombra un secreto.
  if (/\d/.test(token)) return strong || (!/^\p{Lu}{1,6}-?\d{1,6}$/u.test(token) && (token.replace(/\D/g, '').length >= 3 || (/\p{L}/u.test(token) && token.length >= 6)));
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

const COPULA = '(?:siendo|se llama|cambi[oó] a|es|son|era|fue|ser[aá]n?|ser[ií]a|sea|is|are|was)';
const AFTER_NOUN = new RegExp(`(?<![\\p{L}\\d])(?:${SECRET_NOUN})(?![\\p{L}\\d])(?:[^.;:=\\n]{0,60}?(?<![\\p{L}\\d])${COPULA}(?![\\p{L}\\d])\\s*[:=]?|[^.;:=\\n]{0,40}?(?:[:=]|->|→))`, 'giu');
/** «entra con ana y girasol»: usuario y contraseña sin nombrarlos. */
const LOGIN_PAIR = /(?<!\p{L})(?:entr[ae]\p{L}*|abr[eai]\p{L}* (?:el|la|su) (?:sistema|aplicaci[oó]n|app|programa|portal)|acced\p{L}*|ingres\p{L}*|logue\p{L}*|autentic\p{L}*|sesión|log in|sign in|login|accesos?|access)(?:[^.;:,\n]{0,40}?\s(?:con|with|as)\s|\s*:)\s*(\S+?)\s*(?:,|\/|:|\s(?:y|e|and|con|with)\s)\s*(\S+)/giu;
/** «los accesos de la demo: ventas / girasol». */
const LOGIN_LIST = /(?<!\p{L})(?:accesos?|access|login|sesi[oó]n|usuarios?|users?|cuentas?|accounts?)(?!\p{L})[^.;:\n]{1,60}:\s*\S+?\s*(?:\/|:|\s(?:y|e|and|con|with)\s)\s*(\S+)/giu;
/** «con la palabra girasol se desbloquea la cuenta». */
const SPOKEN_WORD = /(?<!\p{L})(?:palabra|frase|word|phrase)\s+(\S+)/giu;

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

/** En un documento largo no basta una palabra desconocida: tiene que estar en el sitio del secreto. */
const BEFORE_NOUN = new RegExp(`(\\S+)\\s+(?:como|de|as)\\s+(?:la\\s+|su\\s+|the\\s+)?(?:${SECRET_NOUN})(?![\\p{L}\\d])`, 'giu');
const NEXT_TO_NOUN = new RegExp(`(?<![\\p{L}\\d])(?:${SECRET_NOUN})\\s+["«“'\`]?([\\p{L}\\d]\\S*)`, 'giu');
const TYPED = /(?<!\p{L})(?:pon|poner|escrib[ea]|escribir|tecle[ae]|teclear|us[ae]|usar|ingres[ae]|ingresar|type|enter|use)\s+["«“'`]?([\p{L}\d]\S*)/giu;

function namedSecret(text: string): boolean {
  if ([BEFORE_NOUN, NEXT_TO_NOUN, TYPED].some(pattern => [...text.matchAll(pattern)].some(match => !plain(match[1])))) return true;
  return [...text.matchAll(AFTER_NOUN)].some(match => {
    const next = nextWord(text, match.index + match[0].length);
    return next !== undefined && !plain(next);
  });
}

/** Quita de la frase lo que se parece a un valor y no lo es: correos, códigos públicos y cantidades. */
function withoutNoise(value: string): { readonly original: string; readonly text: string } {
  // PASS y FAIL son veredictos de una prueba.
  const original = value.replace(/(?<![\p{L}\d])PASS(?=\s*[:=]\s*\d{1,4}(?![\p{L}\d])|(?!\s*[:=]|[\p{L}\d]))/gu, 'OK').normalize('NFKC').replace(/[\p{Cf}\uE000]/gu, '').replace(/\s+/gu, ' ')
    .replace(/[^\s:=,;<>()"']+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/gu, 'correo').replace(/\[DATO PERSONAL\]|\[?\bREDACTED\b\w*\]?/g, 'dato');
  const business = original.replace(BUSINESS_CODE, (found, at: number) => {
    // «la clave del banco es lluvia»: una palabra cualquiera en minúsculas no es un código de catálogo.
    const [, link, next = ''] = /^\s*(:|=|(?:es|son|era)(?!\p{L}))?\s*(\S+)?/u.exec(original.slice(at + found.length))!;
    if (/^["«“]?[\p{Lu}\d][\p{Lu}\d.-]*["»”.,;:)]*$/u.test(next)) return ' \uE000';
    return link && !plain(next) ? found : ' ';
  }).replace(/\uE000\s*(?::|=|(?:es|son|era)(?!\p{L}))?\s*\S+/gu, ' ');
  const clean = (from: string, patterns: readonly RegExp[]) => patterns.reduce((rest, pattern) => rest.replace(pattern, ' '), from);
  const text = clean(business, [CASE_ID, QAP_NAME, KEY_COUNT, CSS_ATTRIBUTE, UNKNOWN_KEYWORD, PUBLIC_CODE, TECH, MONEY, ...QUANTITIES]);
  return { original, text: STRONG.test(text) ? text : clean(text, BUSINESS_NUMBERS) };
}

const LOGINS: ReadonlyArray<readonly [RegExp, number]> = [[LOGIN_PAIR, 2], [LOGIN_LIST, 1], [SPOKEN_WORD, 1]];
/** «acceso de pruebas jperez/lluvia». */
const SLASH_LOGIN = /(?<!\p{L})(?:accesos?|access|login|usuarios?|users?|credencial(?:es)?|cuentas?)(?!\p{L})[^.;:\n]{0,60}?\s([\p{L}\d][\p{L}\d._@-]*)\/([^\s/]+)(?=[\s.,;]|$)/giu;
const givesLogin = (text: string) => [...text.matchAll(SLASH_LOGIN)].some(match => !plain(match[1]) && !plain(match[2])) || LOGINS.some(([pattern, group]) => [...text.matchAll(pattern)].some(match => !plain(match[group])));

/** ¿Nombra una contraseña, un NIP o algo parecido? Sirve para el nombre de un campo. */
export const namesSecret = (value: string): boolean => STRONG.test(value.slice(0, 2000).replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2'));

const CHUNK = 1000;
const OVERLAP = 150;
/** Trozos que se solapan: el coste crece con el texto y no con su cuadrado, y ningún secreto queda partido entre dos. */
function* chunks(value: string): Generator<string> {
  for (let from = 0; ; from += CHUNK - OVERLAP) {
    yield value.slice(from, from + CHUNK);
    if (from + CHUNK >= value.length) return;
  }
}

/** Para una frase corta: una regla, un dato, una respuesta. */
export function carriesCredential(value: string): boolean {
  return !secretMatches(value.normalize('NFC'), false).next().done || phrasesCarryCredential(value);
}

function phrasesCarryCredential(value: string): boolean {
  for (const chunk of chunks(value)) if (phraseCarriesCredential(chunk)) return true;
  return false;
}

function phraseCarriesCredential(value: string): boolean {
  const { original, text } = withoutNoise(value);
  const tokens = text.split(/[\s,;]+/u);
  if (text.replace(TAG, ' ').split(/[\s,;]+/u).some(token => looksGenerated(token))) return true;
  const strong = STRONG.test(text);
  const opens = strong || WEAK.test(text);
  if (!opens && !HOLDER.test(original)) return false;
  // Una lista de signos permitidos no es una contraseña.
  const signs = /(?:s[ií]mbolo|signo|especial|symbol|special)/iu.test(original);
  if (tokens.some(token => !(signs && !/[\p{L}\d]/u.test(token)) && (opens || /\p{L}/u.test(token)) && looksLikeValue(token, strong))) return true;
  // Cifras separadas: «48 21», «4-8-2-1».
  if (opens && /(?<!\d)\d(?:[\s.-]*\d){3,}(?!\d)/.test(text)) return true;
  if (givesLogin(text)) return true;
  if (!strong) return false;
  let unquoted = text;
  for (const match of text.matchAll(/["«“'`‘]([^"»”'`’]{3,60})["»”'`’]/gu)) {
    if (!NAMES_OF_SCREEN.test(text.slice(0, match.index)) && !match[1].split(' ').every(plain)) return true;
    unquoted = unquoted.replace(match[0], ' ');
  }
  return plainWordSecret(unquoted);
}

const NEAR_NOUN = new RegExp(`(\\S+\\s+\\S+\\s+\\S+\\s+)?(?<![\\p{L}\\d_-])(?:${SECRET_NOUN})(?![\\p{L}\\d_-])((?:\\s*[:=]?\\s*\\S+){0,8})`, 'giu');
/** Identificadores, fechas, rutas y nombres de código, corrientes en un documento técnico. */
const REFERENCE = /^(?:[\p{Lu}\d]+(?:[-.][\p{Lu}\d]+)*-\d[\d.\p{L}]*|\d{4}-\d\d(?:-\d\d)?|v?\d+(?:\.\d+)+\S*|[0-9a-f]{7,64}|§\S+)$/u;
const SHORT = 90;

/** Una frase de un documento: hay mucho texto que nombra accesos sin dar ninguno, así que importa dónde está el valor. */
function sentenceCarriesCredential(value: string): boolean {
  for (const chunk of chunks(value)) if (chunkCarriesCredential(chunk)) return true;
  return false;
}

function chunkCarriesCredential(value: string): boolean {
  const prose = value.replace(/<\/?\p{L}[\w:-]{0,40}>/gu, ' ').replace(/\]\([^)]*\)/g, ']').replace(/(?!\d+\/\d+\/\d+(?!\d))\S*(?::\/\/|[\\/]\S*[\\/]|@[\w-]+\/)\S*/gu, ' ').replace(/[*]{2}|^#+\s/g, '');
  if (prose.length <= SHORT && !/[{}();]|=>/.test(prose)) {
    const strong = STRONG.test(prose);
    if (!strong && !WEAK.test(prose) && !HOLDER.test(prose)) return phrasesCarryCredential(prose);
    const reference = strong ? /^\p{Lu}{1,6}\d*(?:-[\p{Lu}\d.]+)+$/u : REFERENCE;
    return phrasesCarryCredential(prose.split(/(\s+)/u).map(item => reference.test(item.replace(/^[«"“]+|[,.;:»"”]+$/gu, '')) ? ' ' : item).join(''));
  }
  const { text } = withoutNoise(prose);
  const token = (raw: string) => raw.replace(/^[({"'«“`[|]+|[)}"'»”`\],.;:|]+$/gu, '');
  if (text.replace(TAG, ' ').split(/\s+/u).map(token).some(item => item.length <= 40 && !/[=/()[\]{}<>|\\&$`]/.test(item) && looksGenerated(item))) return true;
  if (givesLogin(text) && prose.length <= SHORT) return true;
  if (!STRONG.test(text)) return false;
  const near = [...text.matchAll(NEAR_NOUN)].flatMap(match => `${match[1] ?? ''} ${match[2]}`.split(/\s+/u).map(token));
  return near.some(item => /[\d!@#$%^&*+]/.test(item) && !REFERENCE.test(item) && !/[()[\]{}<>\\/]|_\w|\w\.\w/.test(item) && looksLikeValue(item, true)) || namedSecret(text);
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());

/** Frases de una línea, cada una con el lugar donde empieza. */
function* sentencesOf(line: string, from: number): Generator<readonly [text: string, start: number]> {
  let at = from;
  for (const [index, piece] of line.split(/(?<=[.?;!])(\s+)(?=[\p{Lu}¿¡"«#-]|[\p{L}_-]{1,40}[:=])/u).entries()) {
    if (index % 2 === 0) yield [piece, at];
    at += piece.length;
  }
}

/**
 * Tapa en un texto solo las frases que llevan una credencial, también bajo un título o en una tabla. Un secreto que
 * ocupa varias líneas deja una sola marca. Sin nada que tapar, devuelve el mismo texto.
 */
export function redactCredentials(document: string, secrets: readonly string[] = []): { readonly text: string; readonly count: number } {
  // La ñ y los acentos pueden llegar como dos caracteres, por ejemplo al copiar de un PDF.
  const source = document.normalize('NFC');
  const shapes = [...secretMatches(source, false)].sort((a, b) => a[0] - b[0]);
  const hit = (text: string) => containsKnownSecret(text, secrets) || sentenceCarriesCredential(text);
  let count = 0;
  let shown = 0;
  let out = '';
  let next = 0;
  let reach = -1;
  /** Mira el tramo y, si lleva un secreto, lo cambia por una marca. */
  const check = (start: number, end: number, carries: () => boolean): boolean => {
    const continues = reach > start;
    for (let range: Range | undefined = shapes[next]; range !== undefined && range[0] < end; range = shapes[++next]) reach = Math.max(reach, range[1]);
    if (reach <= start && !carries()) return false;
    if (!continues) { out += `${source.slice(shown, start)}[REDACTED]`; count += 1; }
    shown = end;
    return true;
  };

  let context = '';
  let columns: string[] | undefined;
  let from = 0;
  for (const raw of source.split('\n')) {
    const start = from + raw.length - raw.trimStart().length;
    const content = raw.trim();
    const end = start + content.length;
    from += raw.length + 1;
    if (!content) { columns = undefined; continue; }
    if (content.includes('|')) {
      const header = columns;
      if (!header) columns = cells(content);
      check(start, end, () => !header ? hit(content) || hit(content.replace(/\|/g, ' ')) : !/^[\s|:-]+$/.test(content) && (hit(content.replace(/\|/g, ' ')) ||
        cells(content).some((cell, index) => STRONG.test(header[index] ?? '') && !/tokens/i.test(header[index]) && cell !== header[index] && hit(`${header[index]}: ${cell}`))));
      continue;
    }
    columns = undefined;
    const item = content.replace(/^(?:[-*+>]|\d+[.)])\s+/, '');
    if (context && item.length < 60 && !/^#|^[\p{L} ]+:$/u.test(content) && check(start, end, () => hit(`${context}: ${item}`))) continue;
    if (/^#/.test(content) || /:$/.test(content)) context = STRONG.test(content) ? content.replace(/^#+\s*|:$/g, '') : '';
    for (const [sentence, at] of sentencesOf(content, start)) check(at, at + sentence.length, () => hit(sentence));
  }
  return count === 0 ? { text: document, count } : { text: out + source.slice(shown), count };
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
