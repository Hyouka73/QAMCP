import { handleTest } from '../test.js';

export interface RunOptions {
  profile?: string;
  headed?: boolean;
}

export async function handleRun(module?: string, options: RunOptions = {}): Promise<void> {
  await handleTest(module, options);
}
