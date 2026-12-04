/**
 * Sites as browser control groups them: the scheme plus the registrable domain (eTLD+1), as
 * Chromium's same-site does, with private registries such as `github.io` counted as suffixes. An IP
 * address or a single-label host (`localhost`) is its own site, whatever the port.
 */
import { getDomain } from "tldts";

/** The site of `url` (`https://example.com`, `http://localhost`), or null if it isn't a web URL. */
export function siteOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const { protocol, hostname } = new URL(url);
  if (protocol !== "http:" && protocol !== "https:") return null;
  const host = registrableHost(hostname);
  return host ? `${protocol}//${host}` : null;
}

/** The registrable part of a host name, or the host itself when it has none (an IP, `localhost`). */
export function registrableHost(hostname: string): string | null {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return null;
  return getDomain(host, { allowPrivateDomains: true }) ?? host;
}

/** How the bar names a site: its host, without the scheme. */
export function siteLabel(site: string): string {
  return site.replace(/^https?:\/\//, "");
}

/**
 * Whether a cookie for `domain` (as CDP reports it, with or without a leading dot) belongs to one
 * of `sites`. Cookies are shared by both schemes of a host, so only the registrable host counts.
 */
export function cookieDomainInSites(domain: string, sites: ReadonlySet<string>): boolean {
  const host = registrableHost(domain.replace(/^\./, ""));
  if (!host) return false;
  for (const site of sites) if (siteLabel(site) === host) return true;
  return false;
}

/** Whether an origin or URL (`https://a.example.com:8443`) is on one of `sites`. */
export function urlInSites(url: string, sites: ReadonlySet<string>): boolean {
  const site = siteOf(url);
  return site !== null && sites.has(site);
}
