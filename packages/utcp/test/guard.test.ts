import { describe, expect, it } from 'vitest';

import { classifyAddress, compileDestinationPolicy, evaluateAddresses, evaluateDestination, evaluateRedirect, evaluateUrl } from '../src/index.js';

import { errorOf } from './helpers/contracts.js';

const strict = compileDestinationPolicy();
const open = compileDestinationPolicy({ allowPrivate: ['0.0.0.0/0', '::/0', 'metadata.google.internal:80', '169.254.169.254:80'] });

describe('clasificación de direcciones', () => {
  it.each([
    ['8.8.8.8', 'public'], ['172.15.255.255', 'public'], ['172.32.0.0', 'public'], ['100.63.255.255', 'public'], ['100.128.0.0', 'public'],
    ['2606:4700::1111', 'public'],
    ['127.0.0.1', 'loopback'], ['127.255.255.255', 'loopback'], ['::1', 'loopback'],
    ['10.0.0.0', 'private'], ['10.255.255.255', 'private'], ['172.16.0.1', 'private'], ['172.31.255.255', 'private'], ['192.168.0.1', 'private'],
    ['0.0.0.0', 'unspecified'], ['0.1.2.3', 'unspecified'], ['::', 'unspecified'],
    ['100.64.0.1', 'cgnat'], ['100.127.255.255', 'cgnat'],
    ['224.0.0.1', 'multicast'], ['239.255.255.255', 'multicast'], ['ff02::1', 'multicast'],
    ['240.0.0.1', 'reserved'], ['255.255.255.255', 'reserved'], ['192.0.0.1', 'reserved'], ['192.0.2.1', 'reserved'],
    ['198.18.0.1', 'reserved'], ['198.51.100.1', 'reserved'], ['203.0.113.1', 'reserved'], ['192.88.99.1', 'reserved'],
    ['2001:db8::1', 'reserved'], ['fec0::1', 'reserved'], ['4000::1', 'reserved'], ['3fff::1', 'reserved'],
    ['fc00::1', 'unique_local'], ['fdff::1', 'unique_local'], ['fe80::1', 'link_local'], ['fe80::1%eth0', 'link_local'],
    ['::ffff:10.0.0.1', 'ipv4_mapped'], ['::ffff:8.8.8.8', 'ipv4_mapped'], ['::ffff:7f00:1', 'ipv4_mapped'],
    ['64:ff9b::10.0.0.1', 'ipv4_embedded'], ['64:ff9b:1::a00:1', 'ipv4_embedded'], ['2002:a00:1::', 'ipv4_embedded'],
    ['::10.0.0.1', 'ipv4_embedded'], ['2001:0:1::1', 'ipv4_embedded'], ['2606:4700::5efe:10.0.0.1', 'ipv4_embedded'],
    ['169.254.169.254', 'metadata'], ['169.254.170.2', 'metadata'], ['169.254.0.0', 'metadata'], ['169.254.255.255', 'metadata'],
    ['100.100.100.200', 'metadata'], ['168.63.129.16', 'metadata'], ['192.0.0.192', 'metadata'],
    ['fd00:ec2::254', 'metadata'], ['fd00:ec2::23', 'metadata'], ['fd20:ce::254', 'metadata'], ['fe80::a9fe:a9fe', 'metadata'],
    ['::ffff:169.254.169.254', 'metadata'], ['64:ff9b::a9fe:a9fe', 'metadata'], ['2002:a9fe:a9fe::', 'metadata'],
    ['2001:0:1::5601:5601', 'metadata'],
    ['no-ip', 'invalid'], ['1.2.3', 'invalid'], ['', 'invalid'], ['0177.0.0.1', 'invalid'],
  ])('%s → %s', (address, expected) => {
    expect(classifyAddress(address)).toBe(expected);
  });
});

describe('evaluateUrl', () => {
  it.each([
    ['file:///etc/passwd'], ['ftp://example.com/'], ['gopher://example.com/'], ['data:text/plain,x'], ['javascript:alert(1)'],
    ['ws://example.com/'], ['wss://example.com/'], ['blob:http://example.com/x'], ['ldap://example.com/'],
  ])('rechaza el esquema de %s', (url) => {
    expect(evaluateUrl(url, open)).toMatchObject({ allowed: false, code: 'blocked_scheme' });
  });

  it.each([
    ['http://user:pass@example.com/'], ['http://user@example.com/'], ['http://:pass@example.com/'], ['http://example.com@127.0.0.1/'],
  ])('rechaza credenciales embebidas en %s y no las filtra', (url) => {
    const verdict = evaluateUrl(url, open);
    expect(verdict).toMatchObject({ allowed: false, code: 'blocked_credentials' });
    expect(verdict.url).not.toContain('@');
  });

  it.each([['no es url'], ['http://'], ['http://999.1.1.1/'], ['http://127.0.0.1.1.1/'], ['http://.../']])('rechaza la URL inválida %s', (url) => {
    expect(evaluateUrl(url, open)).toMatchObject({ allowed: false, code: 'blocked_invalid_url' });
  });

  it.each([
    ['http://127.0.0.1/', 'blocked_loopback'],
    ['http://2130706433/', 'blocked_loopback'],
    ['http://0177.0.0.1/', 'blocked_loopback'],
    ['http://017700000001/', 'blocked_loopback'],
    ['http://0x7f.0.0.1/', 'blocked_loopback'],
    ['http://0x7f000001/', 'blocked_loopback'],
    ['http://127.1/', 'blocked_loopback'],
    ['http://127.0.1/', 'blocked_loopback'],
    ['http://127.0.0.1./', 'blocked_loopback'],
    ['http://%31%32%37.0.0.1/', 'blocked_loopback'],
    ['http://１２７.0.0.1/', 'blocked_loopback'],
    ['http://127。0。0。1/', 'blocked_loopback'],
    ['http:\\\\127.0.0.1\\', 'blocked_loopback'],
    ['http://[::1]/', 'blocked_loopback'],
    ['http://[0:0:0:0:0:0:0:1]/', 'blocked_loopback'],
    ['http://[::]/', 'blocked_unspecified'],
    ['http://0/', 'blocked_unspecified'],
    ['http://[::ffff:127.0.0.1]/', 'blocked_ipv4_mapped'],
    ['http://[::ffff:7f00:1]/', 'blocked_ipv4_mapped'],
    ['http://[64:ff9b::7f00:1]/', 'blocked_ipv4_embedded'],
    ['http://[fc00::1]/', 'blocked_unique_local'],
    ['http://[fe80::1]/', 'blocked_link_local'],
    ['http://10.1/', 'blocked_private'],
    ['http://192.168.257/', 'blocked_private'],
    ['http://172.16.0.1/', 'blocked_private'],
    ['http://100.64.0.1/', 'blocked_cgnat'],
    ['http://224.0.0.1/', 'blocked_multicast'],
    ['http://255.255.255.255/', 'blocked_reserved'],
    ['http://localhost/', 'blocked_localhost_name'],
    ['http://LOCALHOST./', 'blocked_localhost_name'],
    ['http://api.localhost/', 'blocked_localhost_name'],
  ])('bloquea por defecto %s con %s', (url, code) => {
    expect(evaluateUrl(url, strict)).toMatchObject({ allowed: false, code });
  });

  it.each([
    ['http://169.254.169.254/latest/meta-data/'], ['http://2852039166/'], ['http://0xa9fea9fe/'], ['http://0251.0376.0251.0376/'], ['http://169.254.43518/'],
    ['http://169.254.170.2/'], ['http://100.100.100.200/'], ['http://168.63.129.16/'], ['http://[fd00:ec2::254]/'],
    ['http://[::ffff:169.254.169.254]/'], ['http://[64:ff9b::169.254.169.254]/'], ['http://[2002:a9fe:a9fe::]/'],
    ['http://metadata.google.internal/'], ['http://METADATA.google.internal./'], ['http://metadata.azure.com/'], ['http://metadata/'],
    ['http://metadata.goog/'], ['http://instance-data/'], ['http://api.metadata.cloud.ibm.com/'],
    ['http://[fd00:42::42]/'], ['http://[fd00:c1::a9fe:a9fe]/'], ['http://169.254.42.42/'],
    // NAT64 de uso local (RFC 8215) con prefijos /48, /56, /64 y /96.
    ['http://[64:ff9b:1:a9fe:a9:fe00::]/'], ['http://[64:ff9b:1:a9:fe:a9fe::]/'], ['http://[64:ff9b:1::a9:fea9:fe00:0]/'], ['http://[64:ff9b:1::a9fe:a9fe]/'],
    // Prefijos NAT64 propios: /32, /40, /48, /56, /64 y /96.
    ['http://[2001:db8:a9fe:a9fe::]/'], ['http://[2001:db8:a9:fea9:fe::]/'], ['http://[2001:db8:122:a9fe:a9:fe00::]/'],
    ['http://[2001:db8:122:3a9:fe:a9fe::]/'], ['http://[2001:db8:122:344:a9:fea9:fe00::]/'], ['http://[2606:4700::a9fe:a9fe]/'],
    // Compatible, SIIT, ISATAP, 6rd sin alinear, Teredo (cliente y servidor) y otros servicios embebidos.
    ['http://[::a9fe:a9fe]/'], ['http://[::ffff:0:a9fe:a9fe]/'], ['http://[2606:4700::5efe:a9fe:a9fe]/'], ['http://[2a01:e0a:9fe:a9fe::a9fe:a9fe]/'],
    ['http://[2001:0:1:1::5601:5601]/'], ['http://[2001:0:a9fe:a9fe::1]/'], ['http://[64:ff9b:1::100.100.100.200]/'], ['http://[fd12::168.63.129.16]/'],
  ])('los metadatos %s no se desbloquean ni con una allowlist total', (url) => {
    expect(evaluateUrl(url, open)).toMatchObject({ allowed: false, code: 'blocked_metadata' });
  });

  it('una IPv6 que solo se parece a un servicio de metadatos sigue el trato de su rango', () => {
    expect(evaluateUrl('http://[fd00:42::43]/', open)).toMatchObject({ allowed: true, code: 'allowed_by_allowlist' });
    expect(evaluateUrl('http://[64:ff9b:1::10.0.0.1]/', open)).toMatchObject({ allowed: true, code: 'allowed_by_allowlist' });
    expect(evaluateUrl('http://[2606:4700::a9fe:1]/', strict)).toMatchObject({ allowed: true, code: 'allowed_public' });
  });

  it('la allowlist host:puerto es exacta en host y puerto', () => {
    const policy = compileDestinationPolicy({ allowPrivate: ['127.0.0.1:8080', 'localhost:3000', '[::1]:9000', '10.1.0.0/16'] });
    expect(evaluateUrl('http://127.0.0.1:8080/', policy)).toMatchObject({ allowed: true, code: 'allowed_by_allowlist' });
    expect(evaluateUrl('http://127.1:8080/', policy)).toMatchObject({ allowed: true, code: 'allowed_by_allowlist' });
    expect(evaluateUrl('http://127.0.0.1:8081/', policy)).toMatchObject({ allowed: false, code: 'blocked_loopback' });
    expect(evaluateUrl('http://127.0.0.2:8080/', policy)).toMatchObject({ allowed: false, code: 'blocked_loopback' });
    expect(evaluateUrl('http://localhost:3000/', policy)).toMatchObject({ allowed: true, code: 'allowed_by_allowlist' });
    expect(evaluateUrl('http://localhost/', policy)).toMatchObject({ allowed: false, code: 'blocked_localhost_name' });
    expect(evaluateUrl('http://[::1]:9000/', policy)).toMatchObject({ allowed: true, code: 'allowed_by_allowlist' });
    expect(evaluateUrl('http://10.1.2.3/', policy)).toMatchObject({ allowed: true, code: 'allowed_by_allowlist' });
    expect(evaluateUrl('http://10.2.0.0/', policy)).toMatchObject({ allowed: false, code: 'blocked_private' });
  });

  it('allowedSchemes puede restringir a https', () => {
    expect(evaluateUrl('http://example.com/', compileDestinationPolicy({ allowedSchemes: ['https:'] }))).toMatchObject({ code: 'blocked_scheme' });
  });
});

describe('compileDestinationPolicy', () => {
  it.each([['127.0.0.1'], ['host:0'], ['host:70000'], ['10.0.0.0/33'], ['10.0.0/8'], ['a/b'], ['*:80'], ['u@h:80'], ['host:80/x'], ['']])(
    'rechaza la entrada ambigua "%s"',
    (entry) => {
      expect(errorOf(() => compileDestinationPolicy({ allowPrivate: [entry] })).code).toBe('policy_invalid');
    },
  );
});

describe('evaluateAddresses y DNS', () => {
  const url = 'http://example.com/';
  it('una sola dirección privada bloquea el conjunto, sea cual sea su posición', () => {
    expect(evaluateAddresses(url, ['8.8.8.8', '1.1.1.1'], strict)).toMatchObject({ allowed: true, code: 'allowed_public' });
    expect(evaluateAddresses(url, ['8.8.8.8', '10.0.0.1'], strict)).toMatchObject({ allowed: false, code: 'blocked_private', address: '10.0.0.1' });
    expect(evaluateAddresses(url, ['::1', '8.8.8.8'], strict)).toMatchObject({ allowed: false, code: 'blocked_loopback', address: '::1' });
  });
  it('un host en la allowlist no puede resolver a metadatos', () => {
    const policy = compileDestinationPolicy({ allowPrivate: ['example.com:80'] });
    expect(evaluateAddresses(url, ['10.0.0.1'], policy)).toMatchObject({ allowed: true, code: 'allowed_by_allowlist' });
    expect(evaluateAddresses(url, ['169.254.169.254'], policy)).toMatchObject({ allowed: false, code: 'blocked_metadata' });
  });
  it('respuestas vacías, inválidas o fallidas bloquean', async () => {
    const run = async (resolver: () => Promise<string[]>) => (await evaluateDestination(url, open, resolver)).verdicts.at(-1)?.code;
    expect(await run(async () => [])).toBe('blocked_dns_empty');
    expect(await run(async () => ['basura'])).toBe('blocked_invalid_address');
    expect(await run(async () => { throw new Error('ENOTFOUND'); })).toBe('blocked_dns_failure');
  });
  it('no resuelve DNS si la URL ya está bloqueada', async () => {
    let calls = 0;
    const decision = await evaluateDestination('http://localhost/', strict, async () => { calls += 1; return ['8.8.8.8']; });
    expect(decision.addresses).toEqual([]);
    expect(calls).toBe(0);
  });
});

describe('evaluateRedirect', () => {
  const base = { from: 'https://a.test/x', location: '/y', follow: true, hop: 1, maxRedirects: 2, keepsBody: false };
  it.each([
    [{ follow: false }, 'blocked_redirect_not_followed'],
    [{ location: 'http://[' }, 'blocked_redirect_invalid'],
    [{ hop: 3 }, 'blocked_redirect_limit'],
    [{ location: 'http://a.test/y' }, 'blocked_redirect_downgrade'],
    [{ location: 'https://b.test/', keepsBody: true }, 'blocked_redirect_cross_origin_body'],
    [{}, 'allowed_redirect'],
    [{ keepsBody: true }, 'allowed_redirect'],
  ])('%j → %s', (change, code) => {
    expect(evaluateRedirect({ ...base, ...change }).verdict.code).toBe(code);
  });
  it('resuelve Location relativa y distingue cambio de origen por puerto', () => {
    expect(evaluateRedirect(base)).toMatchObject({ nextUrl: 'https://a.test/y', crossOrigin: false });
    expect(evaluateRedirect({ ...base, location: 'https://a.test:444/' })).toMatchObject({ crossOrigin: true });
  });
});
