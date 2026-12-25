import { callModuleTool, hasQaDirectory } from '../lib/module-tool.js';

interface SearchPayload {
  modules_searched: number;
  /** El servidor acota la lista; `total` es el número real. */
  matches: Array<{ module: string; key: string; selector: string }>;
  total: number;
  /** También si se agotó el plazo, o el número de módulos, antes de mirarlos todos. */
  truncated: boolean;
}

export async function handleSearch(query: string, targetModule?: string): Promise<void> {
  const { modules_searched: searched, matches, total, truncated } = hasQaDirectory()
    ? await callModuleTool('qap_project', {
        action: 'search_selectors', query, ...(targetModule ? { module_key: targetModule } : {}),
      }) as unknown as SearchPayload
    : { modules_searched: targetModule ? 1 : 0, matches: [], total: 0, truncated: false };

  if (searched === 0) {
    console.log('No hay módulos disponibles para realizar la búsqueda.');
    return;
  }

  console.log(`\n=== Búsqueda de Selectores para: "${query}" ===`);
  if (truncated && matches.length === total) console.log('Búsqueda incompleta: no se revisaron todos los módulos.');
  if (matches.length === 0) {
    console.log(`No se encontraron selectores que coincidan con "${query}".\n`);
    return;
  }

  console.log(`┌──────────────────────┬──────────────────────────┬──────────────────────────────────────────┐`);
  console.log(`│ Módulo               │ Selector Key             │ Expresión CSS / XPath                    │`);
  console.log(`├──────────────────────┼──────────────────────────┼──────────────────────────────────────────┤`);

  matches.forEach((res) => {
    const mod = res.module.padEnd(20);
    const key = res.key.slice(0, 24).padEnd(24);
    const val = res.selector.slice(0, 40).padEnd(40);
    console.log(`│ ${mod} │ ${key} │ ${val} │`);
  });

  console.log(`└──────────────────────┴──────────────────────────┴──────────────────────────────────────────┘`);
  if (matches.length < total) console.log(`Se muestran los primeros ${matches.length}.`);
  console.log(`Total encontrados: ${total}\n`);
}