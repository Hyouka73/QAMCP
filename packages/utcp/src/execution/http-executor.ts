import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

import { isAllowedHeaderName, isValidHeaderValue, PLACEHOLDER, type HttpContract } from '../contracts.js';
import { evaluateDestination, evaluateRedirect, hostOf, portOf, type DestinationPolicy, type DnsResolver, type GuardVerdict } from '../guard/destination-guard.js';
import { parseIp } from '../guard/ip.js';
import { canonicalJson, sha256Hex, type JsonObject } from '../json.js';
import {
  isCredentialName, REDACTED, redactRequestHeaders, redactResponseHeaders, redactServerUrl, redactUrl, secretsInHeader, secretsInUrl, SecretValues, shownContentType,
  type NameMatcher,
} from '../redaction.js';

import { createResult, type ContractRef, type ExecutionErrorCode, type HttpEvidence, type RedirectHop, type UnaccreditedResult, type UtcpExecutionResult } from './result.js';
import type { SensitiveArguments } from './sensitive-args.js';
import { capture, checkOutput, InvocationRejected, parseOutput, scalarText, withheldDuration, type UtcpClock } from './support.js';

export interface HttpExecutorConfig {
  readonly destination: DestinationPolicy;
  readonly followRedirects: boolean;
  readonly maxRedirects: number;
  readonly maxResponseBytes: number;
  readonly isSensitiveName: NameMatcher;
  /** CA adicional en PEM; se suma a las del sistema. La verificación TLS no puede desactivarse. */
  readonly ca: string | null;
  readonly resolver: DnsResolver;
  readonly clock: UtcpClock;
}

export interface HttpExecutionInput {
  readonly contract: HttpContract;
  readonly ref: ContractRef;
  readonly args: Readonly<Record<string, unknown>>;
  readonly sensitive: SensitiveArguments;
  /** Esquema con el que se comprueba la salida, o null si no se comprueba. */
  readonly outputs: JsonObject | null;
  /** Cabeceras aportadas por el llamador (credenciales). Siempre se redactan. */
  readonly callerHeaders: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
  readonly sensitiveInputs: boolean;
  /** Null si no se piden extractos. */
  readonly excerptChars: number | null;
}

interface PreparedRequest {
  method: string;
  url: string;
  /** `url` con los argumentos sensibles ya ocultos en su posición, por cortos que sean. */
  readonly shownUrl: string;
  headers: Record<string, string>;
  body: Buffer | null;
}

/** Estado observable del intercambio, válido aunque se interrumpa a medias. */
interface Exchange {
  /** URL pedida: base de las referencias relativas de la respuesta. */
  readonly url: string;
  /** Solo se anota el estado: ni cabeceras ni cuerpo. */
  readonly withheld: boolean;
  connected: boolean;
  address: string | null;
  status: number | null;
  headers: Record<string, string>;
  chunks: Buffer[];
}
type SendOutcome = { type: 'complete' | 'redirect' | 'timeout' | 'too_large' } | { type: 'network'; cause: string };

const REDIRECT_STATUS = [301, 302, 303, 307, 308];

export async function executeHttp(input: HttpExecutionInput, config: HttpExecutorConfig): Promise<UtcpExecutionResult> {
  const { clock } = config;
  const startedAt = new Date(clock.now()).toISOString();
  const started = clock.monotonic();
  const request = prepareRequest(input);
  const { url: initialUrl } = request;
  const { secrets, alwaysSecret } = requestSecrets(input, request, config.isSensitiveName);
  // Lo que se retira al cambiar de origen forma parte de la petición: no depende de qué nombres oculte la evidencia.
  const credentialHeaders = headerNames(input, input.sensitive.credentials);

  // Se guardan sin redactar y se redactan al cerrar: una redirección posterior puede aportar secretos nuevos.
  const guardDecisions: { readonly verdict: GuardVerdict; readonly url: string }[] = [];
  const redirects: RedirectHop[] = [];
  // Toda URL distinta de la inicial la ha elegido el servidor.
  const showUrl = (url: string): string => (url === initialUrl ? redactUrl(request.shownUrl, secrets) : redactServerUrl(url, secrets));
  let dispatched = false;
  let exchange = newExchange(initialUrl);

  const { signal } = input;
  const deadline = startDeadline(input, clock);

  const finish = (result: DistributiveEvidence, complete = true): UtcpExecutionResult => {
    const readBody = exchange.status !== null && !(REDIRECT_STATUS.includes(exchange.status) && 'location' in exchange.headers);
    const evidence: HttpEvidence = {
      kind: 'http',
      contract: input.ref,
      dispatched,
      request: showRequest(request, showUrl(request.url), secrets, alwaysSecret),
      connectedAddress: exchange.address,
      redirects: redirects.map((hop) => ({ ...hop, from: showUrl(hop.from), to: showUrl(hop.to) })),
      response: exchange.status === null ? null : {
        status: exchange.status,
        headers: redactResponseHeaders(exchange.headers, secrets, exchange.url),
        body: readBody ? capture(Buffer.concat(exchange.chunks), {
          excerptChars: input.excerptChars, secrets, complete, contentType: shownContentType(exchange.headers['content-type'], secrets),
        }) : null,
        complete,
      },
      guardDecisions: guardDecisions.map(({ verdict, url }) => showVerdict(verdict, showUrl(url), secrets)),
      redaction: { valuesNotSearched: secrets.notSearched },
      timing: { startedAt, durationMs: Math.max(0, clock.monotonic() - started), timeoutMs: input.timeoutMs },
    };
    return createResult({ ...result, contract: input.ref, sensitiveInputs: input.sensitiveInputs, evidence });
  };
  /** `deadline` se aborta por el plazo o por el llamador. */
  const interrupted = (): UtcpExecutionResult => (signal?.aborted
    ? finish({ status: 'error', code: 'cancelled', message: 'Invocación cancelada', output: null, cause: null }, false)
    : finish({ status: 'timeout', code: 'http_timeout', message: `Plazo total de ${input.timeoutMs} ms agotado` }, false));
  const blocked = (verdict: BlockedVerdict): UtcpExecutionResult =>
    finish({ status: 'blocked', code: verdict.code, message: secrets.scrub(verdict.message) });

  try {
    for (let hop = 1; ; hop += 1) {
      // Antes de resolver: una invocación ya cancelada tampoco consulta DNS.
      if (deadline.signal.aborted) return interrupted();
      const decision = await untilAborted(evaluateDestination(request.url, config.destination, config.resolver), deadline.signal);
      if (!decision) return interrupted();
      const { url: evaluated } = request;
      guardDecisions.push(...decision.verdicts.map((verdict) => ({ verdict, url: evaluated })));
      const refused = decision.verdicts.find(isBlocked);
      if (refused) return blocked(refused);

      exchange = newExchange(request.url);
      const outcome = await send(request, decision.addresses, exchange, config, deadline.signal);
      dispatched ||= exchange.connected;
      const { location = '' } = exchange.headers;
      const target = URL.canParse(location, request.url) ? new URL(location, request.url).href : location;
      secrets.add(secretsInUrl(target, secrets));
      if (outcome.type === 'timeout') return interrupted();
      if (outcome.type === 'network') {
        return finish({ status: 'error', code: 'http_network_error', message: 'Fallo de red', output: null, cause: outcome.cause }, false);
      }
      if (outcome.type === 'too_large') {
        return finish({
          status: 'error', code: 'http_response_too_large', message: `La respuesta supera ${config.maxResponseBytes} bytes`, output: null, cause: null,
        }, false);
      }
      if (outcome.type === 'complete') break;

      const status = exchange.status ?? 0;
      const toGet = status === 303 ? request.method !== 'HEAD' : (status === 301 || status === 302) && request.method === 'POST';
      const { verdict, nextUrl, crossOrigin } = evaluateRedirect({
        from: request.url,
        location,
        follow: config.followRedirects,
        hop,
        maxRedirects: config.maxRedirects,
        keepsBody: request.body !== null && !toGet,
      });
      guardDecisions.push({ verdict, url: target });
      // Al cambiar de origen se retiran las cabeceras del llamador y toda cabecera sensible; no se recuperan después.
      const stripped = nextUrl !== null && crossOrigin
        ? Object.keys(request.headers).filter((name) => credentialHeaders.includes(name) || isCredentialName(name))
        : [];
      redirects.push({ status, from: request.url, to: target, followed: nextUrl !== null, strippedHeaders: stripped });
      if (nextUrl === null) return blocked(verdict);

      for (const name of stripped) delete request.headers[name];
      if (toGet) {
        request.method = 'GET';
        request.body = null;
        delete request.headers['content-type'];
        delete request.headers['content-length'];
      }
      request.url = nextUrl;
    }

    const read = parseOutput(Buffer.concat(exchange.chunks));
    const { output } = read;
    const status = exchange.status ?? 0;
    if (status < 200 || status > 299) {
      return finish({ status: 'error', code: 'http_status_error', message: `Estado HTTP ${status}`, output, cause: String(status) });
    }
    const violations = checkOutput(input.outputs, read, exchange.headers['content-type'] ?? null, secrets);
    if (violations.length > 0) {
      return finish({ status: 'contract_violation', code: 'output_schema_mismatch', message: 'La respuesta no cumple el esquema de salida', violations });
    }
    return finish({ status: 'ok', code: 'ok', message: 'Invocación completada', output });
  } finally {
    deadline.dispose();
  }
}

/**
 * Como `executeHttp`, para quien no debe conocer la respuesta. La petición y las decisiones se redactan antes de enviar y ya no
 * cambian: una redacción posterior con lo que trae la respuesta diría si coincide con ellas. No sigue redirecciones,
 * porque el salto siguiente lo elegiría el destino.
 */
export async function executeHttpWithheld(input: HttpExecutionInput, config: HttpExecutorConfig): Promise<UtcpExecutionResult> {
  const { clock } = config;
  const startedAt = new Date(clock.now()).toISOString();
  const started = clock.monotonic();
  const request = prepareRequest(input);
  const { secrets, alwaysSecret } = requestSecrets(input, request, config.isSensitiveName);
  const shownUrl = redactUrl(request.shownUrl, secrets);
  const shownRequest = showRequest(request, shownUrl, secrets, alwaysSecret);
  let guardDecisions: readonly GuardVerdict[] = [];
  const exchange = newExchange(request.url, true);
  const deadline = startDeadline(input, clock);

  const finish = (result: DistributiveEvidence, complete = true): UtcpExecutionResult => createResult({
    ...result, contract: input.ref, sensitiveInputs: input.sensitiveInputs, evidence: null,
    withheldEvidence: {
      kind: 'http',
      contract: input.ref,
      dispatched: exchange.connected,
      request: shownRequest,
      connectedAddress: exchange.address,
      response: exchange.status === null ? null : { status: exchange.status, complete },
      guardDecisions,
      timing: { startedAt, durationMs: withheldDuration(clock.monotonic() - started), timeoutMs: input.timeoutMs },
    },
  });
  const failed = (code: ExecutionErrorCode, message: string, complete: boolean): UtcpExecutionResult =>
    finish({ status: 'error', code, message, output: null, cause: null }, complete);
  const interrupted = (): UtcpExecutionResult => (input.signal?.aborted
    ? failed('cancelled', 'Invocación cancelada', false)
    : finish({ status: 'timeout', code: 'http_timeout', message: `Plazo total de ${input.timeoutMs} ms agotado` }, false));

  try {
    if (deadline.signal.aborted) return interrupted();
    const decision = await untilAborted(evaluateDestination(request.url, config.destination, config.resolver), deadline.signal);
    if (!decision) return interrupted();
    guardDecisions = decision.verdicts.map((verdict) => showVerdict(verdict, shownUrl, secrets));
    const refused = decision.verdicts.find(isBlocked);
    if (refused) return finish({ status: 'blocked', code: refused.code, message: secrets.scrub(refused.message) });

    const { type } = await send(request, decision.addresses, exchange, config, deadline.signal);
    switch (type) {
      case 'timeout':
        return interrupted();
      case 'network':
        return failed('http_network_error', 'Fallo de red', false);
      case 'too_large':
        return failed('http_response_too_large', `La respuesta supera ${config.maxResponseBytes} bytes`, false);
      case 'redirect':
        return finish({ status: 'blocked', code: 'blocked_redirect_not_followed', message: 'No se siguen redirecciones' });
      case 'complete': {
        const status = exchange.status ?? 0;
        return status < 200 || status > 299
          ? failed('http_status_error', `Estado HTTP ${status}`, true)
          : finish({ status: 'ok', code: 'ok', message: 'Invocación completada', output: null });
      }
    }
  } finally {
    deadline.dispose();
  }
}

/** Cabeceras del llamador, y las del contrato que llevan alguno de esos argumentos. */
function headerNames(input: HttpExecutionInput, names: ReadonlySet<string>): string[] {
  return [
    ...Object.keys(input.callerHeaders),
    ...input.contract.invocation.params.filter((param) => param.in === 'header' && names.has(param.name)).map((param) => param.wireName),
  ].map((name) => name.toLowerCase());
}

/** Secretos conocidos antes de enviar, y las cabeceras que se ocultan siempre. */
function requestSecrets(input: HttpExecutionInput, request: PreparedRequest, isSensitiveName: NameMatcher): { secrets: SecretValues; alwaysSecret: string[] } {
  const alwaysSecret = headerNames(input, input.sensitive.names);
  const secrets = new SecretValues(input.sensitive.values, isSensitiveName);
  for (const [name, value] of Object.entries(request.headers)) {
    if (alwaysSecret.includes(name) || secrets.isSensitiveName(name)) secrets.add(secretsInHeader(name, value));
  }
  return { secrets, alwaysSecret };
}

function showRequest({ method, headers, body }: PreparedRequest, url: string, secrets: SecretValues, alwaysSecret: readonly string[]): HttpEvidence['request'] {
  return {
    method, url,
    headers: redactRequestHeaders(headers, secrets, alwaysSecret),
    bodySha256: body ? sha256Hex(body) : null,
    bodyBytes: body?.length ?? 0,
  };
}

function showVerdict(verdict: GuardVerdict, url: string, secrets: SecretValues): GuardVerdict {
  return { ...verdict, url, host: verdict.host === null ? null : secrets.scrub(verdict.host), message: secrets.scrub(verdict.message) };
}

/** Se aborta por el plazo o por el llamador. */
function startDeadline({ timeoutMs, signal }: HttpExecutionInput, clock: UtcpClock): { readonly signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  const cancelTimer = clock.schedule(abort, timeoutMs);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      cancelTimer();
      signal?.removeEventListener('abort', abort);
    },
  };
}

type BlockedVerdict = Extract<GuardVerdict, { allowed: false }>;
function isBlocked(verdict: GuardVerdict): verdict is BlockedVerdict {
  return !verdict.allowed;
}

type WithoutContext<T> = T extends unknown ? Omit<T, 'contract' | 'sensitiveInputs' | 'evidence'> : never;
type DistributiveEvidence = WithoutContext<UnaccreditedResult>;

function newExchange(url: string, withheld = false): Exchange {
  return { url, withheld, connected: false, address: null, status: null, headers: {}, chunks: [] };
}

function prepareRequest(input: HttpExecutionInput): PreparedRequest {
  const { invocation } = input.contract;
  const present = invocation.params.filter((param) => input.args[param.name] !== undefined);

  const { names: sensitive } = input.sensitive;
  const path = new Map(present.filter((p) => p.in === 'path').map((p) => [p.wireName, scalarText(p.name, input.args[p.name])]));
  const hiddenPath = new Set(present.filter((p) => p.in === 'path' && sensitive.has(p.name)).map((p) => p.wireName));
  const expanded = invocation.urlTemplate.replace(PLACEHOLDER, (_whole, wireName: string) => {
    const value = path.get(wireName) ?? '';
    if (value === '') throw new InvocationRejected('path_segment_unsafe', `Parámetro de ruta vacío: ${wireName}`, wireName);
    try {
      return encodeURIComponent(value);
    } catch {
      throw new InvocationRejected('argument_not_serializable', `Texto Unicode mal formado: ${wireName}`, wireName);
    }
  });
  // Un segmento "." o ".." cambiaría la ruta autorizada al normalizar la URL.
  if (path.size > 0 && (expanded.split('?', 1)[0] ?? '').split('/').some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment))) {
    throw new InvocationRejected('path_segment_unsafe', 'Un argumento altera la ruta del contrato');
  }
  const url = new URL(expanded);
  const shownUrl = new URL(invocation.urlTemplate.replace(PLACEHOLDER, (_whole, wireName: string) =>
    encodeURIComponent(hiddenPath.has(wireName) ? REDACTED : (path.get(wireName) ?? ''))));

  const headers: Record<string, string> = { ...invocation.headers };
  for (const param of present) {
    const value = input.args[param.name];
    if (param.in === 'query') {
      for (const item of Array.isArray(value) ? (value as unknown[]) : [value]) {
        const text = scalarText(param.name, item);
        url.searchParams.append(param.wireName, text);
        shownUrl.searchParams.append(param.wireName, sensitive.has(param.name) ? REDACTED : text);
      }
    } else if (param.in === 'header') {
      headers[param.wireName.toLowerCase()] = scalarText(param.name, value);
    }
  }
  for (const [rawName, value] of Object.entries(input.callerHeaders)) {
    const name = rawName.toLowerCase();
    if (!isAllowedHeaderName(rawName) || Object.hasOwn(headers, name)) {
      throw new InvocationRejected('header_invalid', `Cabecera no permitida o ya fijada por el contrato: ${rawName}`, rawName);
    }
    headers[name] = value;
  }
  for (const [name, value] of Object.entries(headers)) {
    if (!isValidHeaderValue(value)) throw new InvocationRejected('header_invalid', `Valor de cabecera inválido: ${name}`, name);
  }

  const bodyValue = invocation.bodyParam === null ? undefined : input.args[invocation.bodyParam];
  const body = bodyValue === undefined ? null : Buffer.from(canonicalJson(bodyValue), 'utf8');
  if (body) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(body.length);
  }
  headers['accept-encoding'] = 'identity';
  return { method: invocation.method, url: url.href, shownUrl: shownUrl.href, headers, body };
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | null> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      resolve(null);
      return;
    }
    signal.addEventListener('abort', () => resolve(null), { once: true });
    work.then(resolve, reject);
  });
}

/**
 * Una petición, sin reintentos ni seguimiento. `lookup` devuelve solo direcciones ya validadas:
 * no hay segunda resolución DNS entre la decisión del guard y la conexión.
 */
function send(
  request: PreparedRequest,
  addresses: readonly string[],
  exchange: Exchange,
  config: HttpExecutorConfig,
  signal: AbortSignal,
): Promise<SendOutcome> {
  return new Promise((resolve) => {
    const url = new URL(request.url);
    const secure = url.protocol === 'https:';
    const pinned = addresses.map((address) => ({ address, family: net.isIP(address) }));
    const lookup: net.LookupFunction = (_hostname, options, callback) => {
      if (options.all) callback(null, pinned);
      else callback(null, pinned[0]?.address ?? '', pinned[0]?.family);
    };
    const options: https.RequestOptions = {
      protocol: url.protocol,
      hostname: hostOf(url),
      port: portOf(url),
      path: url.pathname + url.search,
      method: request.method,
      headers: request.headers,
      lookup,
      // Agente propio: sin reutilizar sockets ni heredar el proxy de entorno del agente global.
      agent: secure ? new https.Agent({ keepAlive: false }) : new http.Agent({ keepAlive: false }),
      ...(secure ? { rejectUnauthorized: true, ...(config.ca === null ? {} : { ca: [...tls.rootCertificates, config.ca] }) } : {}),
    };

    let settled = false;
    const settle = (outcome: SendOutcome): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      req.destroy();
      resolve(outcome);
    };
    const onAbort = (): void => settle({ type: 'timeout' });
    const onError = (error: NodeJS.ErrnoException): void => settle({ type: 'network', cause: error.code ?? error.name });

    const req = (secure ? https : http).request(options);
    req.on('error', onError);
    req.on('close', () => settle({ type: 'network', cause: 'CONNECTION_CLOSED' }));
    req.on('socket', (socket) => {
      socket.once('connect', () => {
        exchange.connected = true;
        exchange.address = socket.remoteAddress ?? null;
        // Defensa en profundidad: el par real debe ser una de las direcciones validadas.
        const peer = parseIp(socket.remoteAddress ?? '');
        if (!addresses.some((address) => parseIp(address)?.value === peer?.value)) settle({ type: 'network', cause: 'UNEXPECTED_PEER' });
      });
    });
    req.on('response', (response) => {
      exchange.status = response.statusCode ?? 0;
      // Al retener, el desenlace depende solo del estado: no de si llegó `Location`.
      if (exchange.withheld && REDIRECT_STATUS.includes(exchange.status)) {
        settle({ type: 'redirect' });
        return;
      }
      if (!exchange.withheld) exchange.headers = Object.fromEntries(
        Object.entries(response.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : (value ?? '')]),
      );
      if (REDIRECT_STATUS.includes(exchange.status) && response.headers.location !== undefined) {
        settle({ type: 'redirect' });
        return;
      }
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        if (settled) return;
        const room = config.maxResponseBytes - size;
        size += chunk.length;
        if (!exchange.withheld) exchange.chunks.push(chunk.subarray(0, room));
        if (size > config.maxResponseBytes) settle({ type: 'too_large' });
      });
      response.on('end', () => settle(response.complete ? { type: 'complete' } : { type: 'network', cause: 'INCOMPLETE_RESPONSE' }));
      response.on('error', onError);
    });

    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    else req.end(request.body ?? undefined);
  });
}
