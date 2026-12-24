import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const source = fileURLToPath(new URL('../../src', import.meta.url));

const RUNNER = `
import { readFileSync } from 'node:fs';
import { serializeEvidence, validateDocument } from './src/index.js';
const [, , documentPath, request] = process.argv;
const bytes = readFileSync(documentPath);
const before = process.memoryUsage().rss;
const start = performance.now();
const evidence = validateDocument(bytes, JSON.parse(request));
serializeEvidence(evidence);
const ms = performance.now() - start;
// maxRSS es el pico del proceso: incluye los transitorios que un rss posterior ya no muestra.
const peakMb = (process.resourceUsage().maxRSS * 1024 - before) / 2 ** 20;
console.log(JSON.stringify({ verdict: evidence.verdict, code: evidence.code, ms, peakMb }));
`;

export interface IsolatedRun {
  readonly verdict: string;
  readonly code: string | null;
  readonly ms: number;
  readonly peakMb: number;
}

/**
 * Valida en un proceso hijo con el heap limitado: agotar la memoria es incapturable, así que si el
 * arreglo se rompe debe morir el hijo, no el ejecutor de pruebas ni la máquina. Transpila `src/` a
 * una carpeta temporal para no depender de un `dist/` que podría estar desactualizado.
 */
export class IsolatedValidator {
  private readonly folder = mkdtempSync(join(tmpdir(), 'qap-docval-hijo-'));

  constructor() {
    for (const file of readdirSync(source, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts'))) {
      const target = join(this.folder, 'src', file.replace(/\.ts$/, '.js'));
      mkdirSync(dirname(target), { recursive: true });
      const { outputText } = ts.transpileModule(readFileSync(join(source, file), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      writeFileSync(target, outputText);
    }
    writeFileSync(join(this.folder, 'package.json'), '{"type":"module"}');
    writeFileSync(join(this.folder, 'run.js'), RUNNER);
  }

  run(document: Uint8Array, request: object): IsolatedRun {
    const path = join(this.folder, 'documento.bin');
    writeFileSync(path, document);
    const child = spawnSync(process.execPath, ['--max-old-space-size=400', join(this.folder, 'run.js'), path, JSON.stringify(request)], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    if (child.status !== 0) throw new Error(`El proceso hijo murió (${child.status ?? child.signal}): ${child.stderr.match(/FATAL ERROR.*/)?.[0] ?? child.stderr.slice(0, 500)}`);
    return JSON.parse(child.stdout) as IsolatedRun;
  }

  dispose(): void {
    rmSync(this.folder, { recursive: true, force: true });
  }
}
