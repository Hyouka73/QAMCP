// Proceso real que resuelve la clave de sesión del host. Espera en la primera comprobación del archivo hasta que
// todos los demás han llegado a ella: así todos ven que la clave falta. Solo publica un hash, nunca la clave.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const [, , moduleFile, directory, barrier, id, total] = process.argv;
const { existsSync } = fs;
let waited = false;
fs.existsSync = path => {
  const found = existsSync(path);
  if (!waited && String(path).endsWith('host-session.key')) {
    waited = true;
    fs.writeFileSync(join(barrier, id), '');
    while (fs.readdirSync(barrier).length < Number(total)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  return found;
};
syncBuiltinESMExports();
const { resolveOrProvisionHostSessionKey } = await import(pathToFileURL(moduleFile).href);
const key = resolveOrProvisionHostSessionKey(directory, {});
process.stdout.write(key === undefined ? 'undefined' : createHash('sha256').update(key).digest('hex'));
