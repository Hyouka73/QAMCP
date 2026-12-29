import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect } from 'vitest';

/** The public server ran with a saved session: a verdict and its steps, without video, trace or text of a page. Images only with their data covered. */
export function expectPrivateRun(root: string, data: Record<string, unknown>): void {
  expect(data, JSON.stringify(data)).toMatchObject({ capture: expect.stringMatching(/^(?:covered|suppressed)$/), attempt_id: expect.any(String), execution_id: expect.any(String),
    artifacts: { video_path: null, trace_zip_path: null } });
  const run = join(root, '.qa/runtime/runs', String(data.attempt_id));
  const files = existsSync(run) ? readdirSync(run, { recursive: true, encoding: 'utf8' }).filter(name => name.includes('.')) : [];
  expect(files.filter(name => !name.endsWith('.json') && !/pantalla-\d+\.png$/.test(name) && name !== '.qap-committed')).toEqual([]);
  const saved = [join(root, '.qa/executions', `${String(data.execution_id)}.json`), ...files.filter(name => name.endsWith('.json')).map(name => join(run, name))].map(path => readFileSync(path, 'utf8')).join('\n');
  expect(saved).toContain('coincide');
  expect(saved).not.toMatch(/set-cookie|storageState|"cookies"/i);
}
