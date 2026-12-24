import net from 'node:net';

export interface ParsedIp {
  readonly family: 4 | 6;
  readonly value: bigint;
}

export type AddressClass =
  | 'public'
  | 'metadata'
  | 'loopback'
  | 'private'
  | 'unspecified'
  | 'cgnat'
  | 'link_local'
  | 'unique_local'
  | 'multicast'
  | 'reserved'
  | 'ipv4_mapped'
  | 'ipv4_embedded'
  | 'invalid';

export interface Cidr {
  readonly family: 4 | 6;
  readonly base: bigint;
  readonly bits: number;
}

/** Solo acepta la forma estricta; las formas ofuscadas las normaliza antes el parser WHATWG de URL. */
export function parseIp(address: string): ParsedIp | null {
  if (net.isIPv4(address)) return { family: 4, value: ipv4Value(address) };
  const bare = address.split('%', 1)[0] ?? '';
  if (!net.isIPv6(bare)) return null;
  // Los dos últimos grupos pueden venir en notación decimal con puntos.
  const hex = bare.replace(/[\d.]+\.[\d.]+$/, (dotted) => {
    const v4 = ipv4Value(dotted);
    return `${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  });
  const [head = '', tail] = hex.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = Array.from({ length: 8 - left.length - right.length }, () => '0');
  const groups = tail === undefined ? left : [...left, ...zeros, ...right];
  return { family: 6, value: groups.reduce((acc, group) => (acc << 16n) | BigInt(`0x${group}`), 0n) };
}

function ipv4Value(address: string): bigint {
  return address.split('.').reduce((acc, octet) => (acc << 8n) | BigInt(octet), 0n);
}

export function parseCidr(text: string): Cidr | null {
  const [address, bitsText, extra] = text.split('/');
  if (address === undefined || bitsText === undefined || extra !== undefined || !/^\d{1,3}$/.test(bitsText)) return null;
  const ip = address.includes('%') ? null : parseIp(address);
  const bits = Number(bitsText);
  if (!ip || bits > width(ip.family)) return null;
  return { family: ip.family, base: ip.value, bits };
}

export function inCidr(ip: ParsedIp, cidr: Cidr): boolean {
  if (ip.family !== cidr.family) return false;
  const shift = BigInt(width(cidr.family) - cidr.bits);
  return ip.value >> shift === cidr.base >> shift;
}

function width(family: 4 | 6): number {
  return family === 4 ? 32 : 128;
}

function table(entries: readonly (readonly [string, AddressClass])[]): readonly (readonly [Cidr, AddressClass])[] {
  return entries.map(([text, cls]) => {
    const cidr = parseCidr(text);
    if (!cidr) throw new Error(`CIDR interno inválido: ${text}`);
    return [cidr, cls] as const;
  });
}

/** Servicios de metadatos e identidad de nube. Ninguna allowlist los desbloquea. */
const METADATA = table([
  ['169.254.0.0/16', 'metadata'], // AWS, GCP, Azure, OCI, ECS (169.254.170.2), Tencent...
  ['100.100.100.200/32', 'metadata'], // Alibaba Cloud
  ['168.63.129.16/32', 'metadata'], // Azure WireServer (dirección pública)
  ['192.0.0.192/32', 'metadata'], // Oracle Cloud clásico
  ['fd00:ec2::/32', 'metadata'], // AWS IPv6 (IMDS, ECS, DNS)
  ['fd20:ce::254/128', 'metadata'], // GCP IPv6
  ['fd00:42::42/128', 'metadata'], // Scaleway IPv6
  ['fd00:c1::a9fe:a9fe/128', 'metadata'], // Oracle Cloud IPv6
  ['fe80::a9fe:a9fe/128', 'metadata'], // OpenStack IPv6
]);

/**
 * Direcciones exactas de los servicios de la tabla anterior. Se buscan en cualquier IPv6, también con
 * un prefijo de traducción desconocido (NAT64 propio, 6rd): al ser valores de 32 bits concretos, la
 * coincidencia casual es despreciable, cosa que no ocurriría con el rango 169.254.0.0/16 entero.
 */
const METADATA_IPV4_HOSTS: readonly bigint[] = [
  '169.254.169.254', // AWS, GCP, Azure, OCI, OpenStack, DigitalOcean, Hetzner...
  '169.254.169.253', // DNS de AWS
  '169.254.170.2', // Credenciales de tareas ECS
  '169.254.170.23', // EKS Pod Identity
  '169.254.42.42', // Scaleway
  '169.254.0.23', '169.254.10.10', // Tencent Cloud
  '100.100.100.200', '168.63.129.16', '192.0.0.192',
].map(ipv4Value);

const IPV4_SPECIAL = table([
  ['0.0.0.0/8', 'unspecified'],
  ['10.0.0.0/8', 'private'],
  ['100.64.0.0/10', 'cgnat'],
  ['127.0.0.0/8', 'loopback'],
  ['172.16.0.0/12', 'private'],
  ['192.0.0.0/24', 'reserved'],
  ['192.0.2.0/24', 'reserved'],
  ['192.88.99.0/24', 'reserved'],
  ['192.168.0.0/16', 'private'],
  ['198.18.0.0/15', 'reserved'],
  ['198.51.100.0/24', 'reserved'],
  ['203.0.113.0/24', 'reserved'],
  ['224.0.0.0/4', 'multicast'],
  ['240.0.0.0/4', 'reserved'],
]);

const IPV6_SPECIAL = table([
  ['::/128', 'unspecified'],
  ['::1/128', 'loopback'],
  ['::ffff:0:0/96', 'ipv4_mapped'],
  ['::/96', 'ipv4_embedded'], // IPv4-compatible (obsoleta)
  ['::ffff:0:0:0/96', 'ipv4_embedded'], // SIIT
  ['64:ff9b::/96', 'ipv4_embedded'], // NAT64
  ['64:ff9b:1::/48', 'ipv4_embedded'], // NAT64 local
  ['2002::/16', 'ipv4_embedded'], // 6to4
  ['2001::/32', 'ipv4_embedded'], // Teredo
  ['fc00::/7', 'unique_local'],
  ['fe80::/10', 'link_local'],
  ['fec0::/10', 'reserved'],
  ['ff00::/8', 'multicast'],
  ['2001::/23', 'reserved'],
  ['2001:db8::/32', 'reserved'],
  ['3fff::/20', 'reserved'],
]);
const IPV6_GLOBAL = table([['2000::/3', 'public']]);

function lookup(ip: ParsedIp, entries: readonly (readonly [Cidr, AddressClass])[]): AddressClass | undefined {
  return entries.find(([cidr]) => inCidr(ip, cidr))?.[1];
}

/** 32 bits a partir de la posición `offset`, contada desde el más significativo. */
function bitsAt(value: bigint, offset: number): bigint {
  return (value >> BigInt(96 - offset)) & 0xffffffffn;
}

/** Formato RFC 6052: la IPv4 sigue al prefijo y salta el octeto reservado (bits 64 a 71). */
function rfc6052(value: bigint, prefixBits: number): bigint {
  const withoutReserved = ((value >> 64n) << 56n) | (value & ((1n << 56n) - 1n));
  return prefixBits === 96 ? value & 0xffffffffn : (withoutReserved >> BigInt(88 - prefixBits)) & 0xffffffffn;
}

/** IPv4 que un traductor o túnel conocido alcanzaría a partir de esta IPv6. */
function embeddedIpv4(ip: ParsedIp): bigint[] {
  const { value } = ip;
  const low = value & 0xffffffffn;
  const candidates = [low];
  if (value >> 112n === 0x2002n) candidates.push(bitsAt(value, 16)); // 6to4
  if (value >> 96n === 0x20010000n) candidates.push(low ^ 0xffffffffn, bitsAt(value, 32)); // Teredo: cliente y servidor
  // El bloque de uso local admite prefijos propios de cualquier longitud a partir de /48 (RFC 8215).
  if (value >> 80n === 0x0064ff9b0001n) candidates.push(...[48, 56, 64].map((bits) => rfc6052(value, bits)));
  return candidates;
}

/** ¿Contiene un servicio de metadatos en alguna posición de RFC 6052 o en cualquier límite de octeto? */
function embedsMetadataHost(ip: ParsedIp): boolean {
  const candidates = [32, 40, 48, 56, 64, 96].map((bits) => rfc6052(ip.value, bits));
  for (let offset = 0; offset <= 96; offset += 8) candidates.push(bitsAt(ip.value, offset));
  candidates.push((ip.value & 0xffffffffn) ^ 0xffffffffn);
  return candidates.some((value) => METADATA_IPV4_HOSTS.includes(value));
}

function isIsatap(ip: ParsedIp): boolean {
  const marker = (ip.value >> 32n) & 0xffffffffn;
  return marker === 0x00005efen || marker === 0x02005efen;
}

export function classifyAddress(address: string): AddressClass {
  const ip = parseIp(address);
  if (!ip) return 'invalid';
  if (lookup(ip, METADATA)) return 'metadata';
  if (ip.family === 4) return lookup(ip, IPV4_SPECIAL) ?? 'public';
  if (embedsMetadataHost(ip)) return 'metadata';

  const special = lookup(ip, IPV6_SPECIAL) ?? (isIsatap(ip) ? 'ipv4_embedded' : undefined);
  if (special === 'ipv4_mapped' || special === 'ipv4_embedded') {
    const metadata = embeddedIpv4(ip).some((value) => lookup({ family: 4, value }, METADATA));
    return metadata ? 'metadata' : special;
  }
  // Fuera de 2000::/3 no hay unicast global asignado: se bloquea por defecto.
  return special ?? lookup(ip, IPV6_GLOBAL) ?? 'reserved';
}
