import { realpathSync } from 'node:fs';

import { callLocalQapTool, withLocalQapClient } from '@qap/mcp';
import { FileSystemStorage } from '@qap/knowledge';
import { GitAdapter, GitDiffError } from '@qap/git-adapter';

import { DataError } from '../errors.js';

export interface TestCommandOptions {
  tags?: string;
  case?: string;
  shard?: string;
  headed?: boolean;
  retries?: string;
  failFast?: boolean;
  fromDiff?: boolean;
  forceUnlock?: boolean;
  profile?: string;
}


// AR-52 v2.0, restricted to terminal responses supported by this synchronous client.
// A successful transport, a legacy result alone or an empty selection never authorize zero.
// 16 is accredited structure: it is not a residual risk next to a failure (10), but it never becomes zero.
export function executionExitCode(codes: number[]): number {
  if (codes.includes(18)) return 18;
  if (codes.includes(11)) return 11;
  if (codes.includes(10)) return codes.some(code => ![0, 10, 16].includes(code)) ? 11 : 10;
  for (const veto of [12, 13, 14, 15]) if (codes.includes(veto)) return veto;
  if (codes.includes(0)) return codes.every(code => code === 0) ? 0 : 15;
  return codes.includes(16) ? 16 : 17;
}

// AR-52 S requires an accredited structural check, so a failed one is a failure and not a 16.
function structuralOutcome(payload: Record<string, unknown>): number {
  const cases = Array.isArray(payload.cases) ? payload.cases as Array<{ structural_result?: unknown }> : [];
  const results = cases.length ? cases.map(item => item.structural_result) : [payload.structural_result];
  const unresolved = results.some(value => value !== 'passed' && value !== 'failed');
  if (results.includes('failed')) return unresolved ? 11 : 10;
  return unresolved || payload.structural_result !== 'passed' ? 14 : 16;
}

export function outcome(payload: Record<string, unknown>, isError: boolean): number {
  if (payload.code === 'execution_digest_mismatch') return 18;
  if (payload.status === 'blocked' || payload.functional_verdict === 'blocked') return 14;
  if (isError || payload.status === 'error' || payload.status === 'partial') return 12;
  if (payload.status === 'completed' && payload.code === 'structural_observation' &&
      payload.functional_verdict === 'indeterminate') return structuralOutcome(payload);
  if (payload.functional_verdict === 'indeterminate') return 14;
  if (payload.scope === 'functional_effect' && payload.execution_id && payload.attempt_id) {
    if (payload.functional_verdict === 'fail' && payload.result === 'failed' && payload.status === 'completed') return 10;
    if (payload.functional_verdict === 'pass' && payload.result === 'passed' && payload.status === 'success' &&
        payload.evidence === 'assertion_timeline') return 0;
  }
  return 12;
}

export async function handleTest(
  moduleArg: string | undefined,
  options: TestCommandOptions = {}
): Promise<void> {
  if (options.forceUnlock || options.tags !== undefined || options.shard !== undefined ||
      options.retries !== undefined || options.failFast) {
    throw new DataError('operation_disabled: usa un modulo, --case, --from-diff o --profile con el plan vigente del servidor.');
  }

  const targetPath = realpathSync(process.cwd());
  const storage = new FileSystemStorage({ rootDir: targetPath });
  let modules: string[];
  try {
    modules = options.fromDiff
      ? await new GitAdapter({ cwd: targetPath }).getAffectedModules(storage)
      : moduleArg ? [moduleArg] : await storage.listModules();
  } catch (error) {
    if (error instanceof GitDiffError) throw new DataError(error.message);
    throw error;
  }
  if (options.fromDiff && moduleArg) modules = modules.filter(name => name === moduleArg);
  if (!modules.length) {
    console.log(JSON.stringify({ code: 'empty_selection', count: 0, message: 'Nada que ejecutar.' }));
    process.exitCode = 17;
    return;
  }


  if (options.headed && process.platform === 'win32') {
    console.error('Aviso: con --headed, Windows puede contar un fallo de contraseña cada vez que se abre la ventana. Con varios seguidos, bloquea tu cuenta unos minutos.');
  }
  await withLocalQapClient(async client => {
    const codes: number[] = [];
    for (const module of modules) {
      const response = await callLocalQapTool(client, 'qap_test', {
        targetPath, module,
        ...(options.case ? { case_ids: [options.case] } : {}),
        ...(options.profile ? { profile: options.profile } : {}),
        ...(options.headed ? { headed: true } : {}),
      });
      const payload = response.payload as Record<string, unknown>;
      const code = outcome(payload, response.isError);
      codes.push(code);
      console.log(JSON.stringify({ ...payload, exit_code: code }));
      if (response.isError) break;
    }
    process.exitCode = executionExitCode(codes);
  }, { workspaceRoot: targetPath });
}
