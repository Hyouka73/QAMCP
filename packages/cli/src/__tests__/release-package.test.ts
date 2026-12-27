import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CLI_PACKAGE_FILES, checkCliPackageFiles } from '../../../../scripts/release-package.mjs';

describe('contenido permitido en el paquete publicado', () => {
  let root: string;
  const write = (file: string, content = '') => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'qap-release-package-'));
    for (const file of CLI_PACKAGE_FILES) write(file);
    write('dist/entrypoint.js', 'import { a } from "./chunk-AAAA.js";\nawait import("./dist-BBBB.js");');
    write('dist/chunk-AAAA.js', 'export { a } from "./chunk-CCCC.js";');
    write('dist/chunk-CCCC.js', 'import "node:fs"; export const a = 1;');
    write('dist/dist-BBBB.js', 'export {};');
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it('acepta los archivos previstos y los fragmentos que carga el código, también en cadena', () => {
    expect(checkCliPackageFiles(root)).toEqual({ missing: [], unexpected: [] });
  });

  it('rechaza un .env, un fragmento que nadie carga y cualquier otro archivo', () => {
    write('dist/.env', 'CLAVE=valor');
    write('dist/chunk-VIEJO.js', 'import "./chunk-AAAA.js";');
    write('dist/assets/dialogs/copia.ps1');
    expect(checkCliPackageFiles(root)).toEqual({ missing: [],
      unexpected: ['dist/.env', 'dist/assets/dialogs/copia.ps1', 'dist/chunk-VIEJO.js'] });
  });

  it('detecta un archivo previsto o un fragmento cargado que falta', () => {
    rmSync(join(root, 'LICENSE'));
    rmSync(join(root, 'dist/chunk-CCCC.js'));
    expect(checkCliPackageFiles(root)).toEqual({ missing: ['LICENSE', 'dist/chunk-CCCC.js'], unexpected: [] });
  });
});
