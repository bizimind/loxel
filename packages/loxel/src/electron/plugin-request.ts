/**
 * `loxel.request`: a request to a host the user approved. Main sends it, since a plugin's page can
 * reach nothing, and servers that don't expect browser pages would refuse one.
 */
import { z } from "zod";

import { PluginError } from "../plugins/plugin-error";

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 30_000;

/** Headers that say who is asking, or that change where a request ends up. */
const REFUSED_HEADERS =
  /^(host|origin|referer|cookie|connection|upgrade|te|trailer|transfer-encoding|content-length|expect|proxy-.*|sec-.*)$/i;

export const PluginFetchSchema = z.strictObject({
  url: z.string().max(8192),
  method: z.enum(["GET", "POST"]).default("GET"),
  headers: z
    .record(
      z.string().refine((name) => !REFUSED_HEADERS.test(name), "is a header plugins can't set"),
      z.string().max(8192),
    )
    .default({}),
  body: z
    .string()
    .max(1024 * 1024)
    .optional(),
});
export type PluginFetch = z.infer<typeof PluginFetchSchema>;

export interface PluginFetchResult {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/**
 * `url` if it is an https page on one of `hosts`, else an error. Https proves the host is the one
 * named, so a name that resolves to this machine reaches nothing here.
 */
export function approvedUrl(url: string, hosts: readonly string[]): URL {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (!parsed || parsed.protocol !== "https:")
    throw new PluginError("The address must start with https:");
  if (parsed.port !== "" || parsed.username !== "" || parsed.password !== "") {
    throw new PluginError("The address can't have a port or a user name");
  }
  if (!hosts.includes(parsed.hostname)) {
    throw new PluginError(`The plugin is not allowed to reach ${parsed.hostname}`);
  }
  return parsed;
}

/** Send the request. Every redirect is checked like the first address. */
export async function pluginFetch(
  request: PluginFetch,
  hosts: readonly string[],
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<PluginFetchResult> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = approvedUrl(request.url, hosts);
  const first = url.host;
  let { method, body } = request;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const { host } = url;
    const response = await send(url.href, {
      method,
      // What the plugin set for one host, such as a token, is not for another.
      headers: url.host === first ? request.headers : {},
      ...(body === undefined || method === "GET" ? {} : { body }),
      redirect: "manual",
      credentials: "omit",
      signal,
    }).catch((error: unknown) => {
      throw new PluginError(`Could not reach ${host}`, { cause: error });
    });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || location === null) {
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await limitedText(response),
      };
    }
    await response.body?.cancel();
    url = approvedUrl(new URL(location, url).href, hosts);
    if (response.status !== 307 && response.status !== 308) {
      method = "GET";
      body = undefined;
    }
  }
  throw new PluginError("Too many redirects");
}

async function limitedText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new PluginError("The response is larger than 5 MB");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
