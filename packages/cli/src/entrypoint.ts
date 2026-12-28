/**
 * Entrypoint binario del CLI `qap`.
 *
 * Responsabilidades de este archivo, y solo estas:
 *  1. Construir el programa (routing de subcomandos + parseo de flags),
 *     delegado en `program.ts` / `commands.ts`.
 *  2. Ejecutar el parseo sobre `process.argv`.
 *  3. Capturar cualquier error (de parseo, de un subcomando, o inesperado)
 *     y entregarlo al manejador centralizado (`errors.ts`), que es quien
 *     decide el código de salida POSIX del proceso.
 *
 * Este es el único módulo del paquete con permiso para terminar el
 * proceso (`process.exit`, vía `handleFatalError`); el resto del código
 * del CLI se limita a lanzar errores.
 */

import { realpathSync } from 'node:fs';

import { acknowledgeProjectInitialization, acquireProjectOperation, readProjectResetState, resetHostDirectory, warnTcpConnectCrash } from '@qap/mcp';

import { CliError, handleFatalError } from './errors.js';
import { closeProjectGate, openProjectGate } from './lib/project-gate.js';
import { createProgram } from './program.js';

async function main(): Promise<void> {
  const program = createProgram();
  let initialized: (() => void) | undefined;
  program.hook('preAction', (_program, command) => {
    // The MCP invocation acquires its own project authority.
    if (command.name() === 'discover' && (command.opts().amend || command.opts().phase === 'repo-map')) return;
    // Son los que se conectan a la aplicación; `mcp` avisa al arrancar el servidor.
    if (['test', 'run'].includes(command.name())) warnTcpConnectCrash();
    if (['mcp', 'clean', 'register', 'test', 'run'].includes(command.name())) return;
    const host = resetHostDirectory();
    const root = realpathSync(process.cwd());
    // Commands backed by an MCP tool yield this gate during the call (see lib/project-gate.ts).
    openProjectGate(() => {
      const release = acquireProjectOperation(host);
      try {
        const state = readProjectResetState(host, root);
        if (state?.state === 'pending') throw new CliError('project_reset_incomplete');
        if (state?.state === 'complete') {
          if (command.name() === 'init') initialized = () => acknowledgeProjectInitialization(host, root, state);
          else if (command.name() !== 'status') throw new CliError('project_not_initialized');
        }
        return release;
      } catch (error) { release(); throw error; }
    });
  });
  try {
    await program.parseAsync(process.argv);
    initialized?.();
  } finally { closeProjectGate(); }
}

main().catch(handleFatalError);
