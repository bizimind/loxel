/**
 * Links to a worktree open in Loxel, or to one of its tabs:
 *
 *     loxel://open/worktree/<wt-id>
 *     loxel://open/worktree/<wt-id>/tab/<tab-id>
 *
 * `<wt-id>` is the UUID wt keeps in the worktree's metadata, `<tab-id>` the percent-encoded `id` of
 * `loxel tabs --json`. Any other form is refused, never guessed at. Editor models' `loxel://` URIs
 * (`lib/lsp-uri-translation.ts`) are something else: they stay inside the editor, and none has
 * `open` as its authority, which no server ID may take (`RESERVED_AUTHORITIES`).
 */
import { z } from "zod";

/** The links' scheme, without the colon. */
export const LOXEL_SCHEME = "loxel";

export const loxelLinkSchema = z.object({
  /** The worktree's `wt-id`. */
  worktreeId: z.string(),
  /** The tab in it (its panel's id), or null for the worktree alone. */
  tabId: z.string().nullable(),
});
export type LoxelLink = z.infer<typeof loxelLinkSchema>;

const LINK_PATTERN =
  /^loxel:\/\/open\/worktree\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/tab\/([^/?#]+))?$/;

/** Whether `url` has the links' scheme, whatever follows it. */
export function isLoxelUrl(url: string): boolean {
  return /^loxel:/i.test(url);
}

/** What `url` links to, or null when it is no link of the forms above. */
export function parseLoxelLink(url: string): LoxelLink | null {
  const [, worktreeId, encodedTab] = LINK_PATTERN.exec(url) ?? [];
  if (!worktreeId) return null;
  if (encodedTab === undefined) return { worktreeId, tabId: null };
  try {
    return { worktreeId, tabId: decodeURIComponent(encodedTab) };
  } catch {
    // Not percent-encoded UTF-8.
    return null;
  }
}

/** The URL of `link`, which `parseLoxelLink` reads back. */
export function formatLoxelLink({ worktreeId, tabId }: LoxelLink): string {
  const worktree = `${LOXEL_SCHEME}://open/worktree/${worktreeId}`;
  return tabId === null ? worktree : `${worktree}/tab/${encodeURIComponent(tabId)}`;
}
