// Arranca QAP en este mismo proceso. El rol llega en QAP_ROLE desde .mcp.json y el servidor lo hace cumplir.
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const configurada = process.env.QAP_CLI_ENTRYPOINT;
const delRepositorio = fileURLToPath(new URL('../../../packages/cli/dist/entrypoint.js', import.meta.url));
const entrada = [configurada && !configurada.startsWith('${') ? configurada : undefined, delRepositorio].find(ruta => ruta && existsSync(ruta));

if (!process.env.QAP_ROLE) {
  console.error('Falta QAP_ROLE: el plugin no arranca QAP sin un rol.');
  process.exit(1);
}
if (!entrada) {
  console.error('No se encuentra QAP. Indica su ruta en la configuración del plugin (qap_cli).');
  process.exit(1);
}
process.argv = [process.argv[0], entrada, 'mcp'];
await import(pathToFileURL(entrada).href);
