/**
 * How browser control names who asks (a terminal, by its tab's title, or a program outside Loxel)
 * and how a request names an open tab (`loxel --browser-use --tab`).
 */
/** How the prompt names a request from outside a Loxel terminal (no `LOXEL_TERMINAL_ID`). */
export const OUTSIDE_LOXEL_LABEL = "A program outside Loxel";
/** How it names a Loxel terminal this window has no tab for. */
export const UNKNOWN_TERMINAL_LABEL = "a terminal";

/**
 * Who asks, as a phrase in a sentence: `terminal "pnpm dev"` for a terminal's tab title, or the
 * label itself when it is one of Loxel's phrases. `atStart` capitalizes it to begin a sentence.
 */
export function terminalPhrase(label: string, atStart: boolean): string {
  const phrase =
    label === OUTSIDE_LOXEL_LABEL || label === UNKNOWN_TERMINAL_LABEL
      ? label.charAt(0).toLowerCase() + label.slice(1)
      : `terminal "${label}"`;
  return atStart ? phrase.charAt(0).toUpperCase() + phrase.slice(1) : phrase;
}

/** A browser tab as `--tab` matching sees it. */
export interface TabCandidate {
  title: string;
  url: string;
  /** The window's active tab. */
  active: boolean;
  /** Its group's visible tab. */
  shown: boolean;
}

function sameUrl(a: string, b: string): boolean {
  if (a === b) return true;
  return URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href;
}

/**
 * The tab `query` names, as `--group` names one: by its title, or here also by the URL it shows.
 * Among several, the active tab wins, then one shown in its group, then the first.
 */
export function matchBrowserTab<T extends TabCandidate>(
  tabs: readonly T[],
  query: string,
): T | undefined {
  const wanted = query.trim();
  const matching = tabs.filter((tab) => tab.title === wanted || sameUrl(tab.url, wanted));
  return matching.find((tab) => tab.active) ?? matching.find((tab) => tab.shown) ?? matching[0];
}
