/**
 * En Windows, los Node anteriores a la 24.16.0 y la 26.0 pueden abortar (0xc0000409) al abrir una conexión TCP.
 * Es un defecto de su libuv y QAP no puede evitarlo: solo avisar. Véase packages/utcp/docs/caida-connect-windows.md.
 */
export function hasTcpConnectCrash(version: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return false;
  const [major = 0, minor = 0] = version.replace(/^v/, '').split('.').map(Number);
  if (major === 24) return minor < 16;
  return major < 26 || (major === 26 && minor < 1);
}

let warned = false;

/** Avisa una sola vez por proceso y por stderr: en el servidor MCP, stdout es el canal del protocolo. */
export function warnTcpConnectCrash(version = process.versions.node, platform = process.platform): void {
  if (warned || !hasTcpConnectCrash(version, platform)) return;
  warned = true;
  console.error(`[QAP] Aviso: Node ${version} tiene un defecto en Windows que, de vez en cuando, cierra QAP de golpe al conectarse a una aplicación. ` +
    'Actualiza a Node 24.16.0 o posterior; si usas la rama 26, a la 26.1.0 o posterior.');
}
