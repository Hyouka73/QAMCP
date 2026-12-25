import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { TOOLS } from '../tool-catalog.js';

const packagesDir = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Carga los puertos en un proceso limpio con todos los efectos instrumentados. Los `control` prueban
 * que la instrumentación detecta de verdad cada efecto: sin ellos, una lista vacía no diría nada.
 */
const PROBE = `
import childProcess from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import module from 'node:module';
import net from 'node:net';
import path from 'node:path';

const effects = [];
const spy = (target, name, label) => {
  const original = target[name];
  target[name] = function (...args) { effects.push(label + '.' + name); return original.apply(this, args); };
};
spy(childProcess.ChildProcess.prototype, 'spawn', 'process');
spy(childProcess, 'spawnSync', 'process');
spy(childProcess, 'execFileSync', 'process');
spy(net.Socket.prototype, 'connect', 'net');
spy(net.Server.prototype, 'listen', 'net');
spy(dns.promises, 'lookup', 'dns');
for (const name of ['mkdir', 'open', 'writeFile', 'realpath', 'stat', 'readFile']) spy(fs.promises, name, 'fs');
for (const name of ['mkdirSync', 'writeFileSync']) spy(fs, name, 'fs');
module.syncBuiltinESMExports();
let validatorLoaded = false;
module.registerHooks({
  resolve: (specifier, context, next) => next(
    (validatorLoaded ||= specifier.startsWith('@qap/document-validator'), context.parentURL?.includes('/src/ports/') && specifier.startsWith('.') ? specifier.replace(/\\.js$/, '.ts') : specifier), context),
});

const { createCapabilityPorts } = await import('./src/ports/index.ts');
const imported = [...effects];
const root = path.resolve('no-existe-ports-probe');
const { availability } = createCapabilityPorts({
  workspaceRoot: root,
  utcp: { http: { allowPrivate: ['127.0.0.1:1'] }, cli: { cwd: root, commands: { node: { executable: process.execPath } } } },
  mobile: { adbPath: path.join(root, 'adb'), artifactDirectory: 'evidencia' },
  documentValidation: {},
});
const composed = [...effects];

const { execFile } = await import('node:child_process');
const { realpath } = await import('node:fs/promises');
await new Promise((done) => execFile(process.execPath, ['--version'], done));
await realpath('.');
await new Promise((done) => net.connect(1, '127.0.0.1').on('error', done));
console.log(JSON.stringify({ imported, composed, control: [...new Set(effects)].sort(), availability, validatorLoaded }));
`;

function sources(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => readFileSync(join(directory, file), 'utf8'));
}

describe('arquitectura: un solo servidor MCP', () => {
  it.each(['utcp', 'mobile', 'document-validator'])('@qap/%s es una librería sin binario ni servidor MCP', (name) => {
    const manifest = JSON.parse(readFileSync(join(packagesDir, name, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    expect(manifest).not.toHaveProperty('bin');
    const declared = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((key) => Object.keys(manifest[key] ?? {}));
    expect(declared).not.toContain('@modelcontextprotocol/sdk');

    const files = sources(join(packagesDir, name, 'src'));
    expect(files.length).toBeGreaterThan(0);
    for (const source of files) expect(source).not.toMatch(/@modelcontextprotocol|StdioServerTransport|McpServer/);
  });

  it('el catálogo conserva exactamente sus 24 herramientas', () => {
    expect(TOOLS.map((tool) => tool.name)).toEqual([
      'qap_status', 'qap_init', 'qap_project', 'qap_auth_add', 'qap_auth_provision', 'qap_auth_list', 'qap_context_set',
      'qap_context_ingest', 'qap_session_plan', 'qap_discover', 'qap_plan', 'qap_validate', 'qap_test', 'qap_report', 'qap_server',
      'qap_prune', 'qap_rules_set', 'qap_module_close', 'qap_session_close', 'qap_project_reset', 'qap_start',
      'qap_utcp', 'qap_mobile', 'qap_document_validate',
    ]);
  });

  it('el validador de documentos solo se ejecuta en el proceso hijo', () => {
    const src = join(packagesDir, 'mcp', 'src');
    const users = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.includes('__tests__'))
      .map((file) => ({ file: file.replaceAll('\\', '/'), source: readFileSync(join(src, file), 'utf8') }))
      .filter(({ source }) => source.includes('@qap/document-validator'));
    const typeOnly = /^import type [^;]*? from '@qap\/document-validator';$/gm;
    const usesValues = users.filter(({ source }) => /from\s+['"]@qap\/document-validator|(?:import|require)\s*\(\s*['"]@qap\/document-validator/.test(source.replace(typeOnly, '')));
    expect(users.map(({ file }) => file)).toContain('ports/document-validation-port.ts');
    expect(usesValues.map(({ file }) => file)).toEqual(['ports/document-evaluation-child.ts']);
  });

  it('el proceso hijo no es un servidor MCP ni usa red, disco u otros módulos', () => {
    const source = readFileSync(join(packagesDir, 'mcp', 'src', 'ports', 'document-evaluation-child.ts'), 'utf8');
    const specifiers = [...source.matchAll(/(?:from|import|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g)].map((match) => match[1]);
    expect([...new Set(specifiers)].sort()).toEqual(['@qap/document-validator', 'node:process', 'node:stream', 'node:worker_threads']);
    expect(source).not.toMatch(/getBuiltinModule|process\.binding|process\.env|\bfetch\b|WebSocket/);
  });

  it('de los puertos, solo el aislamiento de documentos lanza procesos, y nunca con shell', () => {
    const ports = join(packagesDir, 'mcp', 'src', 'ports');
    const launchers = readdirSync(ports).filter((file) => readFileSync(join(ports, file), 'utf8').includes('child_process'));
    expect(launchers).toEqual(['document-isolation.ts']);
    const source = readFileSync(join(ports, 'document-isolation.ts'), 'utf8');
    expect(source.match(/\bspawn\(/g)).toHaveLength(1);
    expect(source).toContain('spawn(process.execPath, [');
    expect(source.match(/shell: \w+/g)).toEqual(['shell: false']);
    for (const text of sources(ports)) expect(text).not.toMatch(/@modelcontextprotocol|StdioServerTransport|McpServer/);
  });

  it('importar y componer los puertos no lanza procesos, no abre red y no toca disco', () => {
    const output = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', PROBE], {
      cwd: join(packagesDir, 'mcp'), encoding: 'utf8',
    });
    expect(JSON.parse(output)).toEqual({
      imported: [],
      composed: [],
      control: ['fs.realpath', 'net.connect', 'process.spawn'],
      availability: { utcp: { available: true }, mobile_automation: { available: true }, document_validation: { available: true } },
      validatorLoaded: false,
    });
  });
});
