import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { FileSystemStorage } from '../storage/file-storage.js';

describe('FileSystemStorage (S3-002)', () => {
  let tempDir: string;
  let storage: FileSystemStorage;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'qap-filestorage-test-'));
    storage = new FileSystemStorage({ rootDir: tempDir });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('preserves UUID identity and resolves TC-prefixed generator files through the public storage API', async () => {
    const tc = { _version: '1', id: 'f9e4bc2d-a3e1-4f59-a14b-eaab15acd975', name: 'Canonical proposal', steps: [] };
    await storage.saveTestCase('catalog', tc, 'TC-' + tc.id);
    expect(await storage.listTestCases('catalog')).toEqual(['TC-' + tc.id]);
    expect(await storage.getTestCase('catalog', tc.id)).toEqual(tc);
    expect(await storage.getTestCase('catalog', 'TC-' + tc.id)).toEqual(tc);
    await expect(storage.saveTestCase('catalog', tc, 'other-identity')).rejects.toThrow('filename identity');
  });

  it('debe escribir y leer un archivo de texto correctamente', async () => {
    await storage.write('data/note.txt', 'hola mundo');
    const content = await storage.read('data/note.txt');
    expect(content).toBe('hola mundo');
  });

  it('debe escribir y leer JSON correctamente', async () => {
    await storage.writeJson('data/config.json', { name: 'qap', version: 1 });
    const parsed = await storage.readJson<{ name: string; version: number }>('data/config.json');
    expect(parsed).toEqual({ name: 'qap', version: 1 });
  });

  it('debe confirmar existencia de archivos y directorios', async () => {
    expect(await storage.exists('data/note.txt')).toBe(false);
    await storage.write('data/note.txt', 'x');
    expect(await storage.exists('data/note.txt')).toBe(true);
  });

  it('debe listar el contenido de un directorio', async () => {
    await storage.write('data/a.txt', '1');
    await storage.write('data/b.txt', '2');
    const files = await storage.list('data');
    expect(files.sort()).toEqual(['a.txt', 'b.txt']);
  });

  it('debe leer archivos binarios (PNG) sin corromper los bytes con readBuffer (S5-003)', async () => {
    // Firma real de un PNG: empieza con 0x89, que NO es UTF-8 válido
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80,
    ]);

    mkdirSync(join(tempDir, 'data'), { recursive: true });
    writeFileSync(join(tempDir, 'data', 'shot.png'), pngBytes);

    const result = await storage.readBuffer('data/shot.png');

    expect(Buffer.isBuffer(result)).toBe(true);
    expect(result.equals(pngBytes)).toBe(true);
    // Contraste: leer como texto SÍ corrompe, por eso existe readBuffer
    const asText = await storage.read('data/shot.png');
    expect(Buffer.from(asText).equals(pngBytes)).toBe(false);
  });

  it('debe eliminar archivos', async () => {
    await storage.write('data/note.txt', 'x');
    await storage.delete('data/note.txt');
    expect(await storage.exists('data/note.txt')).toBe(false);
  });

  it('debe crear directorios con mkdir', async () => {
    await storage.mkdir('data/nested/dir');
    expect(existsSync(join(tempDir, 'data', 'nested', 'dir'))).toBe(true);
  });

  it('nunca debe dejar un archivo .tmp huerfano tras una escritura exitosa (atomic write)', async () => {
    await storage.write('data/note.txt', 'contenido final');

    const files = await storage.list('data');
    const tmpFiles = files.filter((f) => f.endsWith('.tmp'));

    expect(tmpFiles).toHaveLength(0);
    expect(readFileSync(join(tempDir, 'data', 'note.txt'), 'utf-8')).toBe('contenido final');
  });

  it('debe crear el directorio de locks bajo .qa/cache/locks al escribir', async () => {
    await storage.write('data/note.txt', 'x');
    expect(existsSync(join(tempDir, '.qa', 'cache', 'locks'))).toBe(true);
  });

  it('debe serializar escrituras concurrentes al mismo archivo sin corromper el contenido (control de concurrencia)', async () => {
    const writes = Array.from({ length: 10 }, (_, i) =>
      storage.write('data/shared.txt', `valor-${i}`)
    );

    await Promise.all(writes);

    const finalContent = await storage.read('data/shared.txt');
    expect(finalContent).toMatch(/^valor-\d$/);
  });

  describe('updateFile', () => {
    const history = '.qa/cache/history/checkout.jsonl';

    it('no crea un archivo que no existe', async () => {
      const mutate = vi.fn(() => 'x');
      expect(await storage.updateFile(history, mutate)).toBe(false);
      expect(mutate).not.toHaveBeenCalled();
      expect(existsSync(join(tempDir, '.qa'))).toBe(false);
    });

    it('con null no escribe, y si mutate lanza el archivo queda igual y sin bloqueo', async () => {
      await storage.write(history, 'uno\n');
      expect(await storage.updateFile(history, () => null)).toBe(false);
      await expect(storage.updateFile(history, () => { throw new Error('ilegible'); })).rejects.toThrow('ilegible');
      expect(await storage.read(history)).toBe('uno\n');
      expect(await storage.updateFile(history, (current) => `${current}dos\n`)).toBe(true);
      expect(await storage.read(history)).toBe('uno\ndos\n');
      expect(readdirSync(join(tempDir, '.qa/cache/history'))).toEqual(['checkout.jsonl']);
    });

    it('no pierde las entradas que appendHistory añade a la vez', async () => {
      await storage.write(history, '');
      const other = new FileSystemStorage({ rootDir: tempDir });
      await Promise.all(Array.from({ length: 6 }, (_, id) => id % 2 === 0
        ? other.appendHistory('checkout', { id })
        : storage.updateFile(history, (current) => `${current}${JSON.stringify({ id })}\n`)));
      const ids = (await storage.read(history)).trim().split('\n').map((line) => (JSON.parse(line) as { id: number }).id);
      expect(ids.sort()).toEqual([0, 1, 2, 3, 4, 5]);
    });
  });

  describe('Configuracion global del proyecto', () => {
    it('debe reportar isInitialized false si no existe .qa/', async () => {
      expect(await storage.isInitialized()).toBe(false);
    });

    it('debe reportar isInitialized true tras crear .qa/', async () => {
      await storage.mkdir('.qa');
      expect(await storage.isInitialized()).toBe(true);
    });

    it('debe guardar y leer environments.yaml', async () => {
      const envs = { version: '1.0', environments: { local: { baseUrl: 'http://localhost:3000' } } };
      await storage.saveEnvironments(envs as never);
      const result = await storage.getEnvironments();
      expect(result).toEqual(envs);
    });

    it('debe guardar y leer context.yaml del proyecto', async () => {
      const ctx = { _version: '1', project_name: 'Test Project' };
      await storage.saveProjectContext(ctx);
      const result = await storage.getProjectContext();
      expect(result).toEqual(ctx);
    });

    it('debe devolver null si system-prompt.yaml no existe', async () => {
      expect(await storage.getSystemPrompt()).toBeNull();
    });
  });

  describe('Dominio de modulos', () => {
    it('debe listar modulos existentes', async () => {
      await storage.mkdir('.qa/modules/checkout');
      await storage.mkdir('.qa/modules/login');
      const modules = await storage.listModules();
      expect(modules.sort()).toEqual(['checkout', 'login']);
    });

    it('debe confirmar si un modulo existe con hasModule', async () => {
      expect(await storage.hasModule('checkout')).toBe(false);
      await storage.mkdir('.qa/modules/checkout');
      expect(await storage.hasModule('checkout')).toBe(true);
    });

    it('debe guardar y leer context.yaml de un modulo', async () => {
      const ctx = { _version: '1', module: 'checkout', objective: 'probar checkout', manually_edited: false };
      await storage.saveModuleContext('checkout', ctx);
      const result = await storage.getModuleContext('checkout');
      expect(result).toEqual(ctx);
    });

    it('debe devolver null si rules.yaml de un modulo no existe', async () => {
      expect(await storage.getModuleRules('checkout')).toBeNull();
    });

    it('debe guardar y leer selectors.json de un modulo', async () => {
      const selectors = { _version: '1', selectors: {} };
      await storage.saveModuleSelectors('checkout', selectors);
      const result = await storage.getModuleSelectors('checkout');
      expect(result).toEqual(selectors);
    });

    it('debe devolver null si semantic-hash.json de un modulo no existe', async () => {
      expect(await storage.getSemanticHash('checkout')).toBeNull();
    });

    it('debe devolver null si repo-map.json de un modulo no existe', async () => {
      expect(await storage.getRepoMap('checkout')).toBeNull();
    });

    it('debe guardar y leer repo-map.json forzando la normalizacion POSIX', async () => {
      const repoMap = {
        _version: '1' as const,
        module: 'checkout',
        files: ['src\\components\\Cart.tsx', 'src\\hooks\\useCart.ts'],
      };
      await storage.saveRepoMap('checkout', repoMap);

      const result = await storage.getRepoMap('checkout');
      expect(result).not.toBeNull();
      expect(result?.module).toBe('checkout');
      expect(result?.files).toEqual(['src/components/Cart.tsx', 'src/hooks/useCart.ts']);
    });
  });

  describe('Planes y casos de prueba', () => {
    it('debe listar solo archivos TC-*.yaml como test cases', async () => {
      await storage.write('.qa/modules/checkout/tests/TC-001.yaml', 'id: TC-001');
      await storage.write('.qa/modules/checkout/tests/TC-002.yaml', 'id: TC-002');
      await storage.write('.qa/modules/checkout/tests/plan.yaml', 'version: 1');

      const cases = await storage.listTestCases('checkout');
      expect(cases.sort()).toEqual(['TC-001', 'TC-002']);
    });

    it('debe guardar un test case usando su id como nombre de archivo', async () => {
      const testCase = { _version: '1', id: 'TC-001', name: 'Login exitoso', steps: [] };
      await storage.saveTestCase('checkout', testCase);
      const result = await storage.getTestCase('checkout', 'TC-001');
      expect(result).toEqual(testCase);
    });
  });

  describe('Resultados de ejecucion e historial', () => {
        it('debe guardar y leer un resultado de ejecucion', async () => {
      const result = {
        _version: '1' as const,
        execution_id: 'exec-001',
        module: 'checkout',
        env: 'staging',
        started_at: new Date().toISOString(),
        finished_at: new Date().toISOString(),
        result: 'passed' as const,
        timed_out: false,
        summary: { total: 1, passed: 1, failed: 0, skipped: 0, not_run: 0 },
        cases: [],
      };
      await storage.saveExecutionResult('exec-001', result);
      const restored = await storage.getExecutionResult('exec-001');
      expect(restored).toEqual(result);
    });

    it('debe devolver null si el resultado de ejecucion no existe', async () => {
      expect(await storage.getExecutionResult('no-existe')).toBeNull();
    });

    it('debe anexar entradas al historial en formato JSONL', async () => {
      await storage.appendHistory('checkout', { event: 'run', status: 'success' });
      await storage.appendHistory('checkout', { event: 'run', status: 'failure' });

      const content = await storage.read('.qa/cache/history/checkout.jsonl');
      const lines = content.trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[0])).toEqual({ event: 'run', status: 'success' });
    });
  });

  describe('Flows multi-modulo', () => {
    it('debe listar flows existentes', async () => {
      await storage.write('.qa/flows/checkout-flow.yaml', 'name: checkout-flow');
      const flows = await storage.listFlows();
      expect(flows).toEqual(['checkout-flow']);
    });

    it('debe guardar y leer un flow', async () => {
      const flow = { _version: '1.0', name: 'checkout-flow', modules: [{ module: 'auth' }, { module: 'checkout' }] };
      await storage.saveFlow('checkout-flow', flow);
      const result = await storage.getFlow('checkout-flow');
      expect(result).toEqual(flow);
    });
  });

  describe('Diagnostico y estado del proyecto', () => {
    it('debe reportar estado no inicializado si no existe .qa/', async () => {
      const status = await storage.getStatus();
      expect(status.initialized).toBe(false);
      expect(status.modules_discovered).toBe(0);
      expect(status.environment_configured).toBe(false);
    });

    it('debe reportar modulos descubiertos y ambiente configurado tras inicializar', async () => {
      await storage.mkdir('.qa/modules/checkout');
      await storage.saveEnvironments({ version: '1.0', environments: {} } as never);

      const status = await storage.getStatus();
      expect(status.initialized).toBe(true);
      expect(status.modules_discovered).toBe(1);
      expect(status.environment_configured).toBe(true);
    });
  });

  describe('updateModuleRules (P3 E1)', () => {
    it('debe crear rules.yaml si no existe y aplicar el mutator', async () => {
      const updated = await storage.updateModuleRules('auth', async (curr) => {
        curr.rules = [
          {
            id: 'default.username.required',
            category: 'campo',
            description: 'Username obligatorio',
            status: 'confirmed',
            source: 'user',
            view: 'default',
          },
        ];
        return curr;
      });

      expect(updated.rules).toHaveLength(1);
      expect(updated.rules?.[0].id).toBe('default.username.required');

      // Leer directamente desde disco con getModuleRules
      const readBack = await storage.getModuleRules('auth');
      expect(readBack).toBeDefined();
      expect(readBack?.rules).toHaveLength(1);
      expect(readBack?.rules?.[0].status).toBe('confirmed');
    });

    it('debe mutar reglas y category_waivers atómicamente en archivo existente', async () => {
      // Primera mutación
      await storage.updateModuleRules('checkout', async (curr) => {
        curr.rules = [
          {
            id: 'default.cart.min',
            category: 'campo',
            description: 'Carrito mínimo 1 ítem',
            status: 'inferred',
            source: 'dom',
            view: 'default',
          },
        ];
        return curr;
      });

      // Segunda mutación: confirmar y agregar waiver
      const second = await storage.updateModuleRules('checkout', async (curr) => {
        const r = curr.rules?.find((x) => x.id === 'default.cart.min');
        if (r) r.status = 'confirmed';
        curr.category_waivers = [
          {
            category: 'sensibilidad',
            view: 'default',
            reason: 'Sin datos personales',
          },
        ];
        return curr;
      });

      expect(second.rules?.[0].status).toBe('confirmed');
      expect(second.category_waivers).toHaveLength(1);
      expect(second.category_waivers?.[0].category).toBe('sensibilidad');
    });

    it('dos llamadas concurrentes no pierden actualizaciones gracias al lock', async () => {
      const p1 = storage.updateModuleRules('concurrency', async (curr) => {
        curr.rules = curr.rules || [];
        curr.rules.push({
          id: 'rule.1',
          category: 'campo',
          description: 'Regla 1',
          status: 'confirmed',
          source: 'user',
          view: 'default',
        });
        return curr;
      });

      const p2 = storage.updateModuleRules('concurrency', async (curr) => {
        curr.rules = curr.rules || [];
        curr.rules.push({
          id: 'rule.2',
          category: 'accion',
          description: 'Regla 2',
          status: 'confirmed',
          source: 'user',
          view: 'default',
        });
        return curr;
      });

      await Promise.all([p1, p2]);

      const finalRules = await storage.getModuleRules('concurrency');
      expect(finalRules?.rules).toHaveLength(2);
      expect(finalRules?.rules?.map((r) => r.id).sort()).toEqual(['rule.1', 'rule.2']);
    });
  });
});