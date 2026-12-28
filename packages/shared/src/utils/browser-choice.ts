// QAP opens the browser of Playwright. Opening the installed Chrome with a new profile counts as a failed Windows password, and ten of them
// lock the account of the person. So Chrome and Edge are used only when the person accepts it, and only while this process lives.

export type InstalledBrowser = 'chrome' | 'msedge';

interface BrowserChoice {
  accepted?: InstalledBrowser;
  /** Whether the browser of Playwright did not start the last time. */
  failed?: boolean;
}

// The packages may be loaded more than once in the same process: they share one answer.
const KEY = Symbol.for('qap.browser-choice');
const choice = (): BrowserChoice => (globalThis as unknown as Record<symbol, BrowserChoice>)[KEY] ??= {};

export function acceptInstalledBrowser(browser: InstalledBrowser | undefined): void { choice().accepted = browser; }
export const acceptedInstalledBrowser = (): InstalledBrowser | undefined => choice().accepted;
/** Undefined until something tries to open it. */
export const ownBrowserFailed = (): boolean | undefined => choice().failed;

/** Starts the browser of Playwright, and the installed one only if the person accepted it. `launch` gets no channel for the first. */
export async function launchOwnBrowser<T>(launch: (channel?: InstalledBrowser) => Promise<T>): Promise<T> {
  try {
    const browser = await launch();
    choice().failed = false;
    return browser;
  } catch (error) {
    choice().failed = true;
    const { accepted } = choice();
    if (!accepted) throw error;
    return launch(accepted);
  }
}
