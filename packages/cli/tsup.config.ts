import { defineConfig } from 'tsup';
import { resolve } from 'node:path';
import { copyPackagedAssets } from '../../scripts/copy-dialog-assets.mjs';

export default defineConfig({
  entry: {
    entrypoint: 'src/entrypoint.ts',
    // Proceso hijo que evalúa documentos: `qap mcp` lo busca junto a su propio módulo, en la raíz de dist.
    'document-evaluation-child': '../mcp/src/ports/document-evaluation-child.ts',
  },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  clean: false,
  minify: false,
  external: ['playwright-core', 'chromium-bidi', 'keytar'],
  banner: {
    js: `#!/usr/bin/env node
import { createRequire as __qapCreateRequire } from 'node:module';
const require = __qapCreateRequire(import.meta.url);`,
  },
  noExternal: [/@qap\/.*/, 'ajv', 'ajv-formats'],
  onSuccess: async () => {
    copyPackagedAssets(resolve('dist'), { includeReporterTemplate: true });
  },
});
