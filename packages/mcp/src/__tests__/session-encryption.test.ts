import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EphemeralCredentialProvider, type ICredentialProvider } from '@qap/auth';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { QapApplicationService } from '../application/application-service.js';

const TOKEN = 'ficha-de-la-sesion-81723';
const session = { cookies: [{ name: 'sid', value: TOKEN }], origins: [], signal: { url: 'http://127.0.0.1:1/panel' } };
let base: string, provider: ICredentialProvider, open: QapApplicationService[];
beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'qap-cifrada-')); provider = new EphemeralCredentialProvider(); open = []; });
afterEach(() => { for (const service of open) service.close(); rmSync(base, { recursive: true, force: true }); });

const start = (credentials = provider) => {
  const service = new QapApplicationService({ hostRootDir: join(base, 'host'), credentialProvider: credentials });
  open.push(service);
  return service;
};
const stop = (service: QapApplicationService) => { open.splice(open.indexOf(service), 1); service.close(); };
const project = (service: QapApplicationService) => {
  const { project: { project_id: id }, environment } = service.createProject({ name: 'A', canonicalRoot: mkdtempSync(join(base, 'carpeta-')), baseUrl: 'http://127.0.0.1:1' });
  const profile = (label: string) => service.upsertProfile({ projectId: id, envId: environment!.env_id, label, status: 'verified' }).profile_id;
  return { id, one: profile('uno'), two: profile('dos') };
};
const paths = () => readdirSync(base, { recursive: true, encoding: 'utf8' }).map(name => join(base, name)).filter(path => statSync(path).isFile());
const inClear = () => paths().filter(path => readFileSync(path, 'latin1').includes(TOKEN));
const file = (profile: string) => paths().find(path => path.endsWith(`${profile}.session.json`))!;

it('no deja la sesión en claro en ningún archivo, y otra ejecución con la misma llave la lee', async () => {
  const first = start();
  const { id, one } = project(first);
  expect(() => first.saveProfileSession(id, one, session)).toThrow('session_key_unavailable');
  await first.prepareSessions(true);
  first.saveProfileSession(id, one, session);
  expect(first.readProfileSession(id, one)?.session).toEqual(session);
  stop(first);
  expect(inClear()).toEqual([]);

  const second = start();
  expect(second.readProfileSession(id, one)?.session).toBeNull();
  await second.prepareSessions();
  expect(second.readProfileSession(id, one)?.session).toEqual(session);
});

it('no acepta una sesión sin su llave, de otra cuenta, cambiada o en claro', async () => {
  const service = start();
  const { id, one, two } = project(service);
  await service.prepareSessions(true);
  service.saveProfileSession(id, one, session);
  service.saveProfileSession(id, two, { ...session, cookies: [] });
  const saved = readFileSync(file(one), 'utf8');
  writeFileSync(file(two), saved);
  expect(service.readProfileSession(id, two)?.session).toBeNull();
  const changed = JSON.parse(saved) as { data: string };
  for (const text of [JSON.stringify({ ...changed, data: 'AAAA' + changed.data.slice(4) }), JSON.stringify(session), 'roto']) {
    writeFileSync(file(one), text);
    expect(service.readProfileSession(id, one)?.session).toBeNull();
  }
  writeFileSync(file(one), saved);
  const stranger = start(new EphemeralCredentialProvider());
  await stranger.prepareSessions();
  expect(stranger.readProfileSession(id, one)?.session).toBeNull();
});

it('cifra la sesión que una versión anterior dejó en claro', async () => {
  const before = start();
  const { id, one } = project(before);
  await before.prepareSessions(true);
  before.saveProfileSession(id, one, session, { ttlMs: 3_600_000 });
  const expires = before.readProfileSession(id, one)!.profile.expires_at;
  stop(before);
  writeFileSync(file(one), JSON.stringify(session, null, 2));
  expect(inClear()).toHaveLength(1);

  const service = start();
  await service.prepareSessions();
  expect(inClear()).toEqual([]);
  expect(service.readProfileSession(id, one)).toMatchObject({ session, expired: false, profile: { expires_at: expires } });
});

it('si una no se puede cifrar, cifra las demás, lo cuenta y lo intenta otra vez', async () => {
  const before = start();
  const { id, one, two } = project(before);
  await before.prepareSessions(true);
  for (const profile of [one, two]) before.saveProfileSession(id, profile, session);
  stop(before);
  const files = [file(one), file(two)];
  for (const path of files) writeFileSync(path, JSON.stringify(session));

  const service = start();
  const write = service.artifacts.writeProjectArtifact.bind(service.artifacts);
  const failing = vi.spyOn(service.artifacts, 'writeProjectArtifact').mockImplementation((...args) => {
    if (args[2].startsWith(one)) throw new Error('EBUSY');
    return write(...args);
  });
  await service.prepareSessions();
  expect(inClear()).toEqual([files[0]]);
  expect(service.sessionsInClear(id)).toBe(1);
  expect(service.readProfileSession(id, one)?.session).toBeNull();
  failing.mockRestore();
  await service.prepareSessions();
  expect(inClear()).toEqual([]);
  expect(service.sessionsInClear(id)).toBe(0);
});

it('sin sesiones guardadas no crea ninguna llave, y al caducar no queda el archivo', async () => {
  const service = start();
  const { id, one } = project(service);
  let asked = 0;
  const counted = start({ ...provider, get: ref => { asked++; return provider.get(ref); } });
  await counted.prepareSessions();
  expect(asked).toBe(0);
  await service.prepareSessions(true);
  service.saveProfileSession(id, one, session);
  service.expireProfileSession(id, one);
  expect(file(one)).toBeUndefined();
  expect(service.readProfileSession(id, one)).toMatchObject({ session: null, expired: true });
});
