/** What a page keeps only in its own tab. The saved session of a browser leaves it out, and some systems hold their sign-in there. */
export type TabStorage = Array<{ name: string; value: string }>;

const MAX_TAB_STORAGE = 256 * 1024;

interface TabPage { evaluate(script: string): Promise<unknown> }
interface TabContext { addInitScript(script: string): Promise<unknown> }

/** Reads the storage of the tab. An entry that holds the password is left out: the session does not need it, and it would reach the disk. */
export async function readTabStorage(page: TabPage, secrets: readonly string[] = []): Promise<TabStorage> {
  const found = await page.evaluate('Object.entries(sessionStorage)').catch(() => []);
  if (!Array.isArray(found)) return [];
  let size = 0;
  return (found as Array<[string, string]>)
    .filter(([, value]) => !secrets.some(secret => secret && value.includes(secret)) && (size += value.length) <= MAX_TAB_STORAGE)
    .map(([name, value]) => ({ name, value }));
}

/** Gives it back to each new tab of that origin, before the page runs. A tab that already has its own is left as it is. */
export async function restoreTabStorage(context: TabContext, origins: ReadonlyArray<{ origin: string; sessionStorage?: TabStorage }> | undefined): Promise<void> {
  const saved = (origins ?? []).filter(item => item.sessionStorage?.length).map(item => [item.origin, item.sessionStorage]);
  if (!saved.length) return;
  await context.addInitScript(`(() => { try {
    const mine = ${JSON.stringify(saved)}.find(([origin]) => origin === location.origin);
    if (mine && !sessionStorage.length) for (const { name, value } of mine[1]) sessionStorage.setItem(name, value);
  } catch { /* A page without storage. */ } })()`);
}
