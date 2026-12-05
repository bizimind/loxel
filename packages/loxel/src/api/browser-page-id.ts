/**
 * A controlled page's id: what `loxel --browser-use` prints and every `loxel browser-use` command
 * takes. It names the page and is its credential: the port of Loxel's browser control endpoint and
 * a secret only that page answers to (`lxp_<port in base 36>_<secret>`), so the CLI reaches the page
 * with nothing looked up. It works while the page stays under control. See
 * docs/BROWSER_CONTROL_SPEC.md#loxel-browser-use.
 */

const PREFIX = "lxp_";
const SECRET = /^[A-Za-z0-9_-]{16,64}$/;

export interface PageAddress {
  port: number;
  secret: string;
}

export function formatPageId({ port, secret }: PageAddress): string {
  return `${PREFIX}${port.toString(36)}_${secret}`;
}

/** The address a page id names, or null if it isn't one. */
export function parsePageId(id: string): PageAddress | null {
  if (!id.startsWith(PREFIX)) return null;
  const rest = id.slice(PREFIX.length);
  const split = rest.indexOf("_");
  if (split <= 0) return null;
  const port = Number.parseInt(rest.slice(0, split), 36);
  const secret = rest.slice(split + 1);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535 || !SECRET.test(secret)) return null;
  return { port, secret };
}

/** Where a page's `loxel browser-use` commands go. */
export function pageCommandUrl({ port, secret }: PageAddress): string {
  return `http://127.0.0.1:${port}/page/${secret}/command`;
}
