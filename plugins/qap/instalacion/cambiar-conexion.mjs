// Cambia la conexión antigua «qap», que no tiene rol, por el plugin. Sin --aplicar solo enseña lo que haría.
//   node cambiar-conexion.mjs --qap <ruta de dist/entrypoint.js>             enseña los pasos
//   node cambiar-conexion.mjs --qap <ruta de dist/entrypoint.js> --aplicar   los hace
//   node cambiar-conexion.mjs --deshacer <carpeta de la copia>               vuelve a como estaba (en una terminal aparte)
// Si «claude» no se encuentra, añade --claude <ruta del programa>.
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: opciones } = parseArgs({ options: { qap: { type: 'string' }, aplicar: { type: 'boolean' }, deshacer: { type: 'string' }, claude: { type: 'string' } } });
const carpeta = process.env.CLAUDE_CONFIG_DIR;
const configuracion = join(carpeta ?? homedir(), '.claude.json');
const anotado = opciones.deshacer && join(resolve(opciones.deshacer), 'claude.txt');
const claude = [opciones.claude, process.env.CLAUDE_CODE_EXECPATH, anotado && existsSync(anotado) ? readFileSync(anotado, 'utf8') : undefined].find(ruta => ruta && existsSync(ruta)) ?? 'claude';
const repositorio = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

function salir(mensaje) { console.error(mensaje); process.exit(1); }
function registrada() {
  if (!existsSync(configuracion)) return undefined;
  return JSON.parse(readFileSync(configuracion, 'utf8')).mcpServers?.qap;
}
/** Nunca enseña la salida ni los argumentos: la conexión antigua puede llevar claves. */
function orden(texto, args, entrada) {
  const { status, error } = spawnSync(claude, args, { input: entrada, encoding: 'utf8', timeout: 120_000, windowsHide: true });
  const bien = !error && status === 0;
  console.log(`${bien ? 'Hecho' : 'Falló'}: ${texto}`);
  return bien;
}
const instalar = ruta => orden('instalar el plugin de QAP', ['plugin', 'install', 'qap', '--marketplace', repositorio, '--scope', 'user', '--config', `qap_cli=${ruta}`]);
const desinstalar = () => orden('quitar el plugin de QAP', ['plugin', 'uninstall', 'qap@qap', '--scope', 'user']);
const quitarAntigua = () => orden('retirar la conexión antigua', ['mcp', 'remove', 'qap', '--scope', 'user']);

if (opciones.deshacer) {
  const copia = join(resolve(opciones.deshacer), 'conexion-qap.json');
  if (!existsSync(copia)) salir('En esa carpeta no está la copia de la conexión.');
  // Claude Code no deja registrar una conexión sin enseñarla cuando la orden sale de una de sus conversaciones.
  if (process.env.CLAUDECODE) salir('Abre una terminal fuera de Claude Code y ejecuta allí esta misma orden. No se ha cambiado nada.');
  // Se repone solo la conexión: devolver el archivo entero borraría lo que Claude Code haya guardado después.
  const repuesta = registrada() !== undefined || orden('reponer la conexión antigua', ['mcp', 'add-json', 'qap', '-', '--scope', 'user'], readFileSync(copia, 'utf8'));
  if (!repuesta) salir('La conexión antigua no se ha repuesto; el plugin sigue instalado.');
  if (!desinstalar()) salir('La conexión antigua está repuesta, pero el plugin sigue instalado.');
  console.log('Abre una conversación nueva para que se note.');
  process.exit(0);
}

if (!opciones.qap || !existsSync(opciones.qap)) salir('Indica con --qap la ruta de dist/entrypoint.js de la versión de QAP que se va a usar.');
const ruta = resolve(opciones.qap);
const antigua = registrada();
console.log(`Conexión antigua «qap»: ${antigua ? 'registrada' : 'no hay ninguna'}.`);
if (!opciones.aplicar) {
  console.log(`Con --aplicar: 1) copia la configuración; 2) instala el plugin con ${ruta}; 3) ${antigua ? 'retira la conexión antigua' : 'nada más que retirar'}. No se ha cambiado nada.`);
  process.exit(0);
}

const copias = join(carpeta ?? join(homedir(), '.claude'), 'copias-qap', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(copias, { recursive: true, mode: 0o700 });
if (existsSync(configuracion)) copyFileSync(configuracion, join(copias, 'claude.json'));
if (claude !== 'claude') writeFileSync(join(copias, 'claude.txt'), claude);
if (antigua) writeFileSync(join(copias, 'conexion-qap.json'), JSON.stringify(antigua), { mode: 0o600 });
console.log(`Hecho: copia en ${copias} (contiene datos privados)`);
if (!instalar(ruta)) salir('No se ha retirado nada: la conexión antigua sigue como estaba.');
if (antigua && !quitarAntigua()) { desinstalar(); salir('Se ha vuelto atrás: la conexión antigua sigue como estaba.'); }
console.log(`Listo. Abre una conversación nueva.${antigua ? ` Para volver atrás: --deshacer "${copias}"` : ''}`);
