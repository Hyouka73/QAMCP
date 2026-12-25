import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { acquireProjectOperation, callLocalQapTool, resetHostDirectory } from '@qap/mcp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handlePlan } from '../commands/plan.js';
import { CliError, ExitCode } from '../errors.js';
import { closeProjectGate, openProjectGate, yieldProjectGate } from '../lib/project-gate.js';

import { authorizeProject, makeProject } from './helpers/authorized-project.js';

vi.mock('@qap/mcp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@qap/mcp')>();
  return { ...actual, callLocalQapTool: vi.fn(actual.callLocalQapTool) };
});

const NOT_RECOVERED = 'project_gate_not_recovered: la operación se completó, pero no se pudo recuperar el bloqueo ' +
  'del proyecto en 2000 ms porque otro proceso lo retiene. Repetir el comando es seguro.';

/** El bloqueo es el real del coordinador; el competidor usa otra conexión, como haría otro proceso. */
describe('recuperación del bloqueo de proyecto', () => {
  const lock = () => acquireProjectOperation(resetHostDirectory());
  const isHeld = (): boolean => {
    try { lock()(); return false; } catch { return true; }
  };
  let rival: (() => void) | undefined;
  let validations: number;
  const enter = () => {
    const release = lock();
    validations += 1;
    return release;
  };

  beforeEach(() => { validations = 0; });
  afterEach(() => {
    closeProjectGate();
    rival?.();
    rival = undefined;
  });

  it('espera a un competidor breve, recupera el bloqueo y revalida el estado', async () => {
    openProjectGate(enter);
    let releasedAt = 0;

    const result = await yieldProjectGate(() => {
      const release = lock();
      setTimeout(() => { releasedAt = performance.now(); release(); }, 400);
      return Promise.resolve('hecho');
    });

    expect(result).toBe('hecho');
    expect(releasedAt).toBeGreaterThan(0);
    expect(validations).toBe(2);
    expect(isHeld()).toBe(true);
    closeProjectGate();
    expect(isHeld()).toBe(false);
  });

  it('si el competidor agota el plazo, dice que la operación se completó y no deja nada tomado', async () => {
    openProjectGate(enter);
    const started = performance.now();

    const failure: unknown = await yieldProjectGate(() => {
      rival = lock();
      return Promise.resolve('hecho');
    }).catch((error: unknown) => error);

    expect(performance.now() - started).toBeGreaterThanOrEqual(1990);
    expect(failure).toBeInstanceOf(CliError);
    expect(failure).toMatchObject({
      message: NOT_RECOVERED, exitCode: ExitCode.UNAVAILABLE, cause: { code: 'project_storage_busy' },
    });
    expect(validations).toBe(1);
    rival?.();
    expect(isHeld()).toBe(false);
  }, 15_000);

  it.each([
    [{ status: 'empty', code: 'no_test_cases' }, ' (no_test_cases)'],
    [{ status: 'empty' }, ''],
  ])('si la herramienta no guardó nada, no afirma que la operación se completó: %j', async (payload, code) => {
    openProjectGate(enter);

    await expect(yieldProjectGate(() => {
      rival = lock();
      return Promise.resolve({ isError: false, payload });
    })).rejects.toMatchObject({
      message: `project_gate_not_recovered: la herramienta no guardó ningún resultado${code} y, además, no se pudo recuperar ` +
        'el bloqueo del proyecto en 2000 ms porque otro proceso lo retiene. Repetir el comando es seguro.',
      exitCode: ExitCode.UNAVAILABLE,
    });
    expect(validations).toBe(1);
  }, 15_000);

  it.each([
    [{ status: 'confirmation_required', read_only: true }, 'solo se completó una consulta y no se modificó nada, pero'],
    [{ status: 'success', backup_path: '.qa/cache/backups/checkout/id' }, 'la operación se completó (respaldo en .qa/cache/backups/checkout/id), pero'],
    [{ status: 'success', backup_path: null }, 'la operación se completó, pero'],
  ])('distingue una consulta previa de una operación aplicada: %j', async (payload, outcome) => {
    openProjectGate(enter);

    await expect(yieldProjectGate(() => {
      rival = lock();
      return Promise.resolve({ isError: false, payload });
    })).rejects.toMatchObject({
      message: `project_gate_not_recovered: ${outcome} no se pudo recuperar el bloqueo del proyecto en 2000 ms porque otro proceso ` +
        'lo retiene. Repetir el comando es seguro.',
      exitCode: ExitCode.UNAVAILABLE,
    });
  }, 15_000);

  it('un estado inválido tras la espera se propaga sin reintentos', async () => {
    let entries = 0;
    openProjectGate(() => {
      const release = lock();
      entries += 1;
      if (entries > 1) { release(); throw new CliError('project_reset_incomplete'); }
      return release;
    });

    await expect(yieldProjectGate(() => {
      const release = lock();
      setTimeout(release, 200);
      return Promise.resolve('hecho');
    })).rejects.toThrow('project_reset_incomplete');
    expect(entries).toBe(2);
    expect(isHeld()).toBe(false);
  });

  it.each([
    { isError: true, payload: { status: 'error' } },
    { isError: false, payload: { status: 'blocked' } },
  ])('una respuesta fallida se devuelve sin esperar al competidor: %j', async (response) => {
    openProjectGate(enter);

    await expect(yieldProjectGate(() => {
      rival = lock();
      return Promise.resolve(response);
    })).resolves.toBe(response);
    expect(validations).toBe(1);
  });

  describe('qap plan', () => {
    const original = process.cwd();
    let root: string;

    beforeEach(() => {
      root = makeProject('qap-gate-');
      mkdirSync(join(root, '.qa', 'modules', 'checkout'), { recursive: true });
      writeFileSync(join(root, '.qa', 'modules', 'checkout', 'context.yaml'), 'objective: pagar\nroutes:\n  - /checkout\n');
      authorizeProject(root);
      process.chdir(root);
    });
    afterEach(() => {
      process.chdir(original);
      vi.restoreAllMocks();
      rmSync(root, { recursive: true, force: true });
    });

    it.each([
      { hold: 'breve', releaseAfterMs: 400 },
      { hold: 'más allá del plazo', releaseAfterMs: undefined },
    ])('con plan.json ya guardado y un competidor $hold', async ({ releaseAfterMs }) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { callLocalQapTool: real } = await vi.importActual<typeof import('@qap/mcp')>('@qap/mcp');
      vi.mocked(callLocalQapTool).mockImplementationOnce(async (...args) => {
        const response = await real(...args);
        const release = lock();
        rival = release;
        if (releaseAfterMs !== undefined) setTimeout(release, releaseAfterMs);
        return response;
      });
      openProjectGate(enter);

      const plan = handlePlan('checkout');
      if (releaseAfterMs === undefined) {
        await expect(plan).rejects.toMatchObject({ message: NOT_RECOVERED, exitCode: ExitCode.UNAVAILABLE });
      } else {
        await plan;
        expect(log).toHaveBeenCalledWith("[Plan] Módulo 'checkout' planificado con 1 caso(s).");
      }
      expect(existsSync(join(root, '.qa', 'modules', 'checkout', 'tests', 'plan.json'))).toBe(true);
    }, 30_000);
  });
});
