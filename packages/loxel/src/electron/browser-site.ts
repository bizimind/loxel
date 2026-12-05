/**
 * Sites as browser control groups them: the scheme plus the registrable domain (eTLD+1), as
 * Chromium's same-site does. Chromium reports a page's registrable domain itself
 * (`Page.Frame.domainAndRegistry`, from its own Public Suffix List), so Loxel never parses the list:
 * a site comes from a loaded page, and a URL is on it when its host is that domain or under it. An
 * IP address or a single-label host (`localhost`), which has no registrable domain, is its own
 * site, whatever the port.
 */

/** The parts of a web URL, or null for any other. */
function webUrl(url: string): { scheme: string; host: string } | null {
  if (!URL.canParse(url)) return null;
  const { protocol, hostname } = new URL(url.replace(/^ws(s?):/i, "http$1:"));
  if (protocol !== "http:" && protocol !== "https:") return null;
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host ? { scheme: protocol, host } : null;
}

/** Whether `url` is an `http:` or `https:` page. */
export function isWebUrl(url: string): boolean {
  return webUrl(url) !== null;
}

/**
 * The site of a page at `url` whose registrable domain Chromium reported as `domainAndRegistry`
 * (empty when it has none): `https://example.com`, `http://localhost`.
 */
export function siteFromPage(url: string, domainAndRegistry: string): string | null {
  const parts = webUrl(url);
  if (!parts) return null;
  const domain = domainAndRegistry.toLowerCase() || parts.host;
  return `${parts.scheme}//${domain}`;
}

/** How the bar names a site: its domain, without the scheme. */
export function siteLabel(site: string): string {
  return site.replace(/^https?:\/\//, "");
}

/** Whether `host` is `domain` or a subdomain of it. */
const hostUnder = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** Whether a URL (a WebSocket's counted as its HTTP scheme's) is on one of `sites`. */
export function urlInSites(url: string, sites: ReadonlySet<string>): boolean {
  const parts = webUrl(url);
  if (!parts) return false;
  for (const site of sites) {
    const domain = siteLabel(site);
    if (site.startsWith(parts.scheme) && hostUnder(parts.host, domain)) return true;
  }
  return false;
}

/**
 * Whether a cookie for `domain` (as CDP reports it, with or without a leading dot) belongs to one
 * of `sites`. Cookies are shared by both schemes of a host, so only the domain counts.
 */
export function cookieDomainInSites(domain: string, sites: ReadonlySet<string>): boolean {
  const host = domain.replace(/^\./, "").toLowerCase();
  if (!host) return false;
  for (const site of sites) if (hostUnder(host, siteLabel(site))) return true;
  return false;
}
