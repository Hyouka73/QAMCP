import type { Anchor, AnchorVault } from '../../roles/permission-anchor.js';

/** Hace de almacén de credenciales del sistema: no está en la carpeta, así que reponer archivos no lo cambia. */
export function memoryVault(): AnchorVault {
  let saved: string | undefined;
  return {
    read: async () => { await Promise.resolve(); return saved === undefined ? undefined : JSON.parse(saved) as Anchor; },
    write: async anchor => { await Promise.resolve(); saved = JSON.stringify(anchor); },
  };
}
