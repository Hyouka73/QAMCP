import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, join, dirname, relative, basename } from 'node:path';

import { acceptedInstalledBrowser, launchOwnBrowser, ownBrowserFailed, sanitizeSnippet, type InstalledBrowser } from '@qap/shared';
import { generarRenderTexto, guardPregunta, type Pregunta } from '@qap/engine';

/** Each version of Playwright needs its own browser, so the command names the version that QAP uses. */
const playwrightVersion = (): string => {
  try { return '@' + (createRequire(import.meta.url)('playwright-core/package.json') as { version: string }).version; } catch { return ''; }
};
export const PLAYWRIGHT_INSTALL_COMMAND = `npx playwright-core${playwrightVersion()} install chromium`;

/** Chrome or Edge of this computer. QAP opens them only if the person accepts it. */
export function installedBrowser(): InstalledBrowser | undefined {
  const found = (...paths: string[]) => paths.some(existsSync);
  if (process.platform === 'win32') {
    const prefixes = [process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].filter((item): item is string => Boolean(item));
    if (found(...prefixes.map(prefix => join(prefix, 'Google', 'Chrome', 'Application', 'chrome.exe')))) return 'chrome';
    return found(...prefixes.map(prefix => join(prefix, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))) ? 'msedge' : undefined;
  }
  if (process.platform === 'darwin') {
    return found('/Applications/Google Chrome.app') ? 'chrome' : found('/Applications/Microsoft Edge.app') ? 'msedge' : undefined;
  }
  return found('/opt/google/chrome/chrome', '/usr/bin/google-chrome') ? 'chrome' : found('/opt/microsoft/msedge/msedge') ? 'msedge' : undefined;
}

/** Opens the browser of QAP once in each process, so a browser that does not start is told before the work and not in the middle of it. */
export async function startsOwnBrowser(): Promise<boolean> {
  if (acceptedInstalledBrowser() || ownBrowserFailed() === false) return true;
  try {
    const { chromium } = await import('playwright-core');
    const browser = await launchOwnBrowser(() => chromium.launch({ headless: true, timeout: 10_000 }));
    await browser.close();
    return true;
  } catch { return false; }
}

export async function checkPlaywrightBrowser(): Promise<{ disponible: boolean; error?: string; comando_instalacion: string }> {
  const comando_instalacion = PLAYWRIGHT_INSTALL_COMMAND;
  if (acceptedInstalledBrowser()) return { disponible: true, comando_instalacion };
  if (!ownBrowserFailed()) {
    try {
      const { chromium } = await import('playwright-core');
      // Without a window QAP opens the reduced browser, which Playwright keeps in a folder of its own.
      const full = chromium.executablePath();
      const reduced = full.replace(/([\\/])chromium-(\d+)[\\/].*$/, '$1chromium_headless_shell-$2');
      if (existsSync(reduced)) return { disponible: true, comando_instalacion };
    } catch { /* It counts as missing. */ }
  }
  return { disponible: false, comando_instalacion,
    error: `El navegador que usa QAP no está instalado o no arranca. Instálalo con '${comando_instalacion}'.` };
}

export function buildCorrectionQuestion(campo: string, context: Record<string, unknown> | null | undefined): Pregunta {
  const id = `onboarding.corregir.${campo}`;
  let texto: string;
  let registrarCon = { tool: 'qap_context_set', campo };

  switch (campo) {
    case 'objective': {
      const objStr = typeof context?.objective === 'string' ? context.objective : '';
      const prop = sanitizeSnippet(objStr) || objStr || '';
      texto = `Propuesta actual de objetivo: "${prop}". Escribe el objetivo corregido:`;
      break;
    }
    case 'roles': {
      const prop = ((Array.isArray(context?.roles) ? context.roles : []) as Array<{ name?: string }>).map((r) => r.name || '').filter(Boolean).join(', ');
      texto = `Propuesta actual de roles: "${prop}". Escribe los roles corregidos (separados por coma):`;
      break;
    }
    case 'critical_flows': {
      const prop = ((Array.isArray(context?.critical_flows) ? context.critical_flows : []) as Array<{ name?: string }>).map((f) => f.name || '').filter(Boolean).join(', ');
      texto = `Propuesta actual de flujos críticos: "${prop}". Escribe los flujos críticos corregidos (separados por coma):`;
      break;
    }
    case 'base_url': {
      const prop = typeof context?.base_url === 'string' ? context.base_url : '(sin definir)';
      texto = `Propuesta actual de URL base: "${prop}". Escribe la URL base corregida:`;
      registrarCon = { tool: 'qap_context_set', campo: 'base_url' };
      break;
    }
    default:
      texto = `Escribe el valor corregido para '${campo}':`;
      break;
  }

  const p: Pregunta = {
    id,
    texto,
    formato: 'abierta',
    opciones: [],
    permite_otra: true,
    registrar_con: registrarCon,
  };
  p.render_texto = generarRenderTexto(p);
  return guardPregunta(p) as Pregunta;
}

export function detectarSubcarpetaWorkspace(rootDir: string): string | null {
  let current = resolve(rootDir);
  for (let i = 0; i < 3; i++) {
    const parent = dirname(current);
    if (!parent || parent === current) break;
    current = parent;

    const hasGit = existsSync(join(current, '.git'));
    const hasWorkspaceYaml = existsSync(join(current, 'pnpm-workspace.yaml'));
    let hasPkgWorkspaces = false;
    const pkgPath = join(current, 'package.json');
    if (existsSync(pkgPath)) {
      try {
        const parsedPkg: unknown = JSON.parse(readFileSync(pkgPath, 'utf-8'));
        if (parsedPkg && typeof parsedPkg === 'object' && 'workspaces' in parsedPkg && parsedPkg.workspaces !== undefined) {
          hasPkgWorkspaces = true;
        }
      } catch {
        // ignore
      }
    }

    if (hasGit || hasWorkspaceYaml || hasPkgWorkspaces) {
      const rel = relative(current, rootDir).replace(/\\/g, '/');
      return rel || basename(current);
    }
  }
  return null;
}
