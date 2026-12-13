import * as fs from 'node:fs';
import * as path from 'node:path';

import { FileSystemStorage } from '@qap/knowledge';
import type { FlowDefinition } from '@qap/shared';

export interface FlowCommandOptions {
  env?: string;
  tags?: string;
  headed?: boolean;
  all?: boolean;
  projectRoot?: string;
}

export type FlowAction = 'run' | 'resume' | 'list' | 'validate' | 'debug';

async function loadFlowDefinition(
  storage: FileSystemStorage,
  flowName: string,
  rootDir: string
): Promise<FlowDefinition> {
  const flowFile = path.join(rootDir, '.qa', 'flows', `${flowName}.yaml`);
  if (!fs.existsSync(flowFile)) {
    throw new Error(`No se encontró el flujo '${flowName}' en .qa/flows/${flowName}.yaml`);
  }
  return await storage.getFlow(flowName);
}

function requireName(name: string | undefined, usage: string): string {
  if (!name) {
    throw new Error(usage);
  }
  return name;
}

export async function handleFlowCommand(
  action: FlowAction,
  flowName?: string,
  options: FlowCommandOptions = {}
): Promise<void> {
  const rootDir = options.projectRoot ?? process.cwd();
  const flowStatesDir = path.join(rootDir, '.qa', 'cache', 'flow_states');
  const storage = new FileSystemStorage({ rootDir });

  switch (action) {
    case 'list': {
      console.log('Flujos disponibles en el proyecto:');
      let names: string[];
      try {
        names = await storage.listFlows();
      } catch {
        names = [];
      }
      if (names.length === 0) {
        console.log(' (No hay flujos en .qa/flows)');
      }
      for (const n of names) {
        console.log(` - ${n}`);
      }
      break;
    }

    case 'validate': {
      let names: string[] = [];
      if (options.all) {
        try {
          names = await storage.listFlows();
        } catch {
          names = [];
        }
      } else {
        names.push(requireName(flowName, 'Debe indicar un flujo o usar --all: qap flow validate <flow> | --all'));
      }

      let hasErrors = false;
      for (const n of names) {
        try {
          const def = (await loadFlowDefinition(storage, n, rootDir)) as unknown as Record<string, unknown>;
          const modules = def.modules ?? def.steps;
          if (!Array.isArray(modules) || modules.length === 0) {
            throw new Error("el flujo no define 'modules' (o está vacío)");
          }
          console.log(`✔ ${n}: válido`);
        } catch (err: unknown) {
          hasErrors = true;
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`✘ ${n}: ${msg}`);
        }
      }
      if (hasErrors) process.exitCode = 1;
      break;
    }

    case 'run':
    case 'resume':
      throw new Error('operation_disabled: La ejecucion de flujos requiere autoridad canonica del servidor.');

    case 'debug': {
      const name = requireName(flowName, 'Debe especificar el nombre del flujo a depurar: qap flow debug <flow>');
      console.log(`Estado del flujo '${name}':`);

      if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Nombre de flujo inválido.');
      const checkpointPath = path.join(flowStatesDir, `${name}.state.json`);
      if (fs.existsSync(checkpointPath)) {
        const file = fs.lstatSync(checkpointPath);
        if (!file.isFile() || file.nlink !== 1 || fs.realpathSync(checkpointPath) !== path.resolve(checkpointPath)) {
          throw new Error('Checkpoint no autorizado.');
        }
        let state;
        try { state = JSON.parse(fs.readFileSync(checkpointPath, 'utf8')); }
        catch { throw new Error('Checkpoint ilegible.'); }
        const names = (items: unknown[]) => items.filter(item => typeof item === 'string' && /^[a-zA-Z0-9_.-]+$/.test(item));
        const completed = Array.isArray(state?.completed_modules) ? names(state.completed_modules) : [];
        const variables = names(Object.keys(state?.shared_variables ?? {}));
        console.log('Módulos completados', completed.join(', '));
        for (const key of variables) console.log(`${key} = [REDACTED]`);
      } else {
        console.log(' Sin checkpoint guardado.');
      }

      const backupPath = path.join(flowStatesDir, `${name}.sessions.bak.json`);
      console.log(`Respaldo de sesiones: ${fs.existsSync(backupPath) ? 'existe' : 'no existe'}`);
      break;
    }

    default:
      throw new Error(`Acción desconocida para flow: ${String(action)}`);
  }
}

export async function handleFlow(flowName: string, options: FlowCommandOptions = {}): Promise<void> {
  await handleFlowCommand('run', flowName, options);
}
