import { UtcpError } from '../errors.js';
import { redactUrl } from '../redaction.js';

import { classifyAddress, inCidr, parseCidr, parseIp, type AddressClass, type Cidr } from './ip.js';

export type GuardAllowCode = 'allowed_public' | 'allowed_by_allowlist' | 'allowed_redirect';
export type GuardBlockCode =
  | 'blocked_invalid_url'
  | 'blocked_scheme'
  | 'blocked_credentials'
  | 'blocked_origin_not_allowed'
  | 'blocked_metadata'
  | 'blocked_localhost_name'
  | 'blocked_loopback'
  | 'blocked_private'
  | 'blocked_unspecified'
  | 'blocked_cgnat'
  | 'blocked_link_local'
  | 'blocked_unique_local'
  | 'blocked_multicast'
  | 'blocked_reserved'
  | 'blocked_ipv4_mapped'
  | 'blocked_ipv4_embedded'
  | 'blocked_invalid_address'
  | 'blocked_dns_failure'
  | 'blocked_dns_empty'
  | 'blocked_redirect_not_followed'
  | 'blocked_redirect_invalid'
  | 'blocked_redirect_limit'
  | 'blocked_redirect_downgrade'
  | 'blocked_redirect_cross_origin_body';

interface VerdictBase {
  readonly phase: 'url' | 'address' | 'redirect';
  /** URL evaluada, sin credenciales. */
  readonly url: string;
  readonly host: string | null;
  readonly port: number | null;
  /** Dirección que determinó el veredicto, si la hubo. */
  readonly address: string | null;
  readonly message: string;
}
export type GuardVerdict =
  | (VerdictBase & { readonly allowed: true; readonly code: GuardAllowCode })
  | (VerdictBase & { readonly allowed: false; readonly code: GuardBlockCode });

export interface DestinationPolicyInput {
  /** Puede restringirse a `['https:']`; nunca ampliarse más allá de HTTP(S). */
  readonly allowedSchemes?: readonly ('http:' | 'https:')[];
  /**
   * Orígenes exactos (`https://host:puerto`, tal como los escribe `URL.origin`). Si se indica, cualquier otro se bloquea antes
   * de resolver su nombre, también tras una redirección. Una lista vacía no autoriza ninguno.
   */
  readonly allowedOrigins?: readonly string[];
  /** Entradas `host:puerto` (exactas) o CIDR. Desbloquean rangos privados; nunca metadatos de nube. */
  readonly allowPrivate?: readonly string[];
}
export interface DestinationPolicy {
  readonly schemes: readonly string[];
  /** Null si la política no restringe el origen. */
  readonly origins: ReadonlySet<string> | null;
  readonly endpoints: ReadonlySet<string>;
  readonly cidrs: readonly Cidr[];
}

/** Puerto de resolución DNS. Debe devolver todas las direcciones del nombre. */
export type DnsResolver = (hostname: string) => Promise<readonly string[]>;

const METADATA_HOSTS = [
  'metadata', 'metadata.google.internal', 'metadata.goog', 'metadata.azure.com', 'metadata.azure.internal',
  'metadata.tencentyun.com', 'metadata.oraclecloud.com', 'instance-data', 'instance-data.ec2.internal', 'rancher-metadata',
  'api.metadata.cloud.ibm.com', 'metadata.platformequinix.com', 'metadata.packet.net',
];

const BLOCK_BY_CLASS: Record<Exclude<AddressClass, 'public'>, GuardBlockCode> = {
  metadata: 'blocked_metadata',
  loopback: 'blocked_loopback',
  private: 'blocked_private',
  unspecified: 'blocked_unspecified',
  cgnat: 'blocked_cgnat',
  link_local: 'blocked_link_local',
  unique_local: 'blocked_unique_local',
  multicast: 'blocked_multicast',
  reserved: 'blocked_reserved',
  ipv4_mapped: 'blocked_ipv4_mapped',
  ipv4_embedded: 'blocked_ipv4_embedded',
  invalid: 'blocked_invalid_address',
};

export function compileDestinationPolicy(input: DestinationPolicyInput = {}): DestinationPolicy {
  const schemes: readonly string[] = input.allowedSchemes ?? ['http:', 'https:'];
  if (schemes.length === 0 || schemes.some((s) => s !== 'http:' && s !== 'https:')) {
    throw new UtcpError('policy_invalid', 'allowedSchemes solo admite http: y https:', '#/http/allowedSchemes');
  }
  for (const origin of input.allowedOrigins ?? []) {
    if (!/^https?:/.test(origin) || !URL.canParse(origin) || new URL(origin).origin !== origin) {
      throw new UtcpError('policy_invalid', `Origen inválido: ${origin}`, '#/http/allowedOrigins');
    }
  }
  const endpoints = new Set<string>();
  const cidrs: Cidr[] = [];
  for (const entry of input.allowPrivate ?? []) {
    const fail = (): UtcpError => new UtcpError('policy_invalid', `Entrada de allowlist inválida: ${entry}`, '#/http/allowPrivate');
    if (entry.includes('/')) {
      const cidr = parseCidr(entry);
      if (!cidr) throw fail();
      cidrs.push(cidr);
      continue;
    }
    const match = /^(\[[^\]]+\]|[^:@?#\\*\s]+):(\d{1,5})$/.exec(entry);
    const port = Number(match?.[2]);
    if (!match || port < 1 || port > 65_535 || !URL.canParse(`http://${match[1]}/`)) throw fail();
    endpoints.add(`${hostOf(new URL(`http://${match[1]}/`))}:${port}`);
  }
  return { schemes, origins: input.allowedOrigins ? new Set(input.allowedOrigins) : null, endpoints, cidrs };
}

/** Host normalizado: sin corchetes IPv6 ni puntos finales. WHATWG ya resolvió formas octales, hex y cortas. */
export function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
}

export function portOf(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === 'https:' ? 443 : 80;
}

/** Fase 1 (pura): esquema, credenciales, nombres prohibidos e IP literales. */
export function evaluateUrl(raw: string, policy: DestinationPolicy): GuardVerdict {
  if (!URL.canParse(raw)) {
    return { allowed: false, code: 'blocked_invalid_url', phase: 'url', url: '[INVALID_URL]', host: null, port: null, address: null, message: 'URL inválida' };
  }
  const url = new URL(raw);
  const host = hostOf(url);
  const context = { phase: 'url', url: redactUrl(raw), host: host || null, port: portOf(url), address: null } as const;
  const block = (code: GuardBlockCode, message: string): GuardVerdict => ({ ...context, allowed: false, code, message });

  if (!policy.schemes.includes(url.protocol)) return block('blocked_scheme', 'Esquema no permitido');
  if (url.username || url.password) return block('blocked_credentials', 'La URL contiene credenciales');
  if (!host) return block('blocked_invalid_url', 'La URL no tiene host');
  if (METADATA_HOSTS.includes(host) || host.endsWith('.metadata.google.internal')) {
    return block('blocked_metadata', 'Servicio de metadatos de nube');
  }
  if (parseIp(host)) return evaluateAddresses(raw, [host], policy);

  const listed = policy.endpoints.has(`${host}:${context.port}`);
  if ((host === 'localhost' || host.endsWith('.localhost')) && !listed) {
    return block('blocked_localhost_name', 'Nombre local fuera de la allowlist');
  }
  return listed
    ? { ...context, allowed: true, code: 'allowed_by_allowlist', message: 'Host y puerto en la allowlist' }
    : { ...context, allowed: true, code: 'allowed_public', message: 'Nombre admitido, pendiente de validar sus direcciones' };
}

/** Fase 2 (pura): basta una dirección no admitida para bloquear el destino completo. */
export function evaluateAddresses(raw: string, addresses: readonly string[], policy: DestinationPolicy): GuardVerdict {
  const url = new URL(raw);
  const host = hostOf(url);
  const port = portOf(url);
  const context = { phase: 'address', url: redactUrl(raw), host, port } as const;
  if (addresses.length === 0) {
    return { ...context, allowed: false, code: 'blocked_dns_empty', address: null, message: 'El nombre no tiene direcciones' };
  }
  const endpointListed = policy.endpoints.has(`${host}:${port}`);
  let viaAllowlist = false;
  for (const address of addresses) {
    const cls = classifyAddress(address);
    if (cls === 'public') continue;
    const ip = parseIp(address);
    const unlockable = ip !== null && cls !== 'metadata';
    if (unlockable && (endpointListed || policy.cidrs.some((cidr) => inCidr(ip, cidr)))) {
      viaAllowlist = true;
      continue;
    }
    return { ...context, allowed: false, code: BLOCK_BY_CLASS[cls], address, message: `Dirección no permitida (${cls})` };
  }
  return {
    ...context,
    allowed: true,
    code: viaAllowlist ? 'allowed_by_allowlist' : 'allowed_public',
    address: addresses[0] ?? null,
    message: viaAllowlist ? 'Dirección admitida por allowlist' : 'Direcciones públicas',
  };
}

export interface DestinationDecision {
  readonly verdicts: readonly GuardVerdict[];
  /** Direcciones validadas; la conexión solo puede dirigirse a ellas. Vacía si se bloqueó. */
  readonly addresses: readonly string[];
}

/** Fases 1 y 2 con una única resolución DNS. El origen se comprueba sobre la URL final, antes de resolver. */
export async function evaluateDestination(raw: string, policy: DestinationPolicy, resolver: DnsResolver): Promise<DestinationDecision> {
  const first = evaluateUrl(raw, policy);
  if (!first.allowed) return { verdicts: [first], addresses: [] };
  if (policy.origins && !policy.origins.has(new URL(raw).origin)) {
    const refused: GuardVerdict = { ...first, phase: 'url', address: null, allowed: false, code: 'blocked_origin_not_allowed', message: 'Origen fuera de los autorizados' };
    return { verdicts: [refused], addresses: [] };
  }
  const host = first.host ?? '';
  if (first.phase === 'address') return { verdicts: [first], addresses: [host] };

  let addresses: readonly string[];
  try {
    addresses = [...(await resolver(host))];
  } catch {
    const failure: GuardVerdict = { ...first, phase: 'address', allowed: false, code: 'blocked_dns_failure', message: 'Fallo de resolución DNS' };
    return { verdicts: [first, failure], addresses: [] };
  }
  const second = evaluateAddresses(raw, addresses, policy);
  return { verdicts: [first, second], addresses: second.allowed ? addresses : [] };
}

export interface RedirectContext {
  readonly from: string;
  /** Valor de la cabecera Location, absoluto o relativo. */
  readonly location: string;
  readonly follow: boolean;
  readonly hop: number;
  readonly maxRedirects: number;
  /** La petición siguiente conservaría cuerpo (307/308). */
  readonly keepsBody: boolean;
}
export type RedirectDecision =
  | { readonly verdict: Extract<GuardVerdict, { allowed: true }>; readonly nextUrl: string; readonly crossOrigin: boolean }
  | { readonly verdict: Extract<GuardVerdict, { allowed: false }>; readonly nextUrl: null; readonly crossOrigin: boolean };

/** Reglas propias del salto (pura). El destino debe pasar además `evaluateDestination`. */
export function evaluateRedirect(context: RedirectContext): RedirectDecision {
  const from = new URL(context.from);
  const target = URL.canParse(context.location, from) ? new URL(context.location, from) : null;
  const base = {
    phase: 'redirect',
    url: target ? redactUrl(target.href) : '[INVALID_URL]',
    host: target ? hostOf(target) || null : null,
    port: target ? portOf(target) : null,
    address: null,
  } as const;
  const crossOrigin = target !== null && target.origin !== from.origin;
  const block = (code: GuardBlockCode, message: string): RedirectDecision =>
    ({ verdict: { ...base, allowed: false, code, message }, nextUrl: null, crossOrigin });

  if (!context.follow) return block('blocked_redirect_not_followed', 'La política no sigue redirecciones');
  if (!target) return block('blocked_redirect_invalid', 'Location inválida');
  if (context.hop > context.maxRedirects) return block('blocked_redirect_limit', `Más de ${context.maxRedirects} redirecciones`);
  if (from.protocol === 'https:' && target.protocol === 'http:') return block('blocked_redirect_downgrade', 'Degradación de https a http');
  if (crossOrigin && context.keepsBody) {
    return block('blocked_redirect_cross_origin_body', 'El salto reenviaría el cuerpo a otro origen');
  }
  target.hash = '';
  return {
    verdict: { ...base, allowed: true, code: 'allowed_redirect', message: 'Salto admitido, pendiente de validar el destino' },
    nextUrl: target.href,
    crossOrigin,
  };
}
