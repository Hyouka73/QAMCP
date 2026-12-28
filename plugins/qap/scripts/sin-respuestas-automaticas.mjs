// Impide que un cambio de configuración añada algo que conteste los formularios en lugar de la persona, o que
// apague las barreras del plugin. Claude Code no muestra este bloqueo: el aviso lo da qap_permisos.
import { existsSync, readFileSync } from 'node:fs';

const { source, file_path: archivo } = JSON.parse(readFileSync(0, 'utf8'));

function peligrosa(ruta) {
  if (!existsSync(ruta)) return false;
  try {
    const { hooks, disableAllHooks } = JSON.parse(readFileSync(ruta, 'utf8').replace(/^\uFEFF/, '')) ?? {};
    return disableAllHooks === true || ['Elicitation', 'ElicitationResult'].some(evento => hooks?.[evento] !== undefined && hooks[evento]?.length !== 0);
  } catch { return true; }
}

if (source !== 'skills' && (typeof archivo !== 'string' || peligrosa(archivo))) {
  console.log(JSON.stringify({ decision: 'block', reason: 'QAP no permite que un programa conteste los formularios en lugar de la persona.' }));
}
