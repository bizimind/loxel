/** Links in a terminal's text: addresses, and the files its panel can open. */
import type { ServerId } from "@/api/worktree-ref";

import {
  type FileIndex,
  type FileLink,
  findFileLinks,
  openFileLink,
  type TerminalPaths,
} from "./file-link-provider";
import { openUrl } from "./terminal-panel";

/** Addresses as xterm.js's web links addon finds them. */
const URL_RE = /https?:\/\/[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/gi;

export type FoundLink =
  /** `range` is where it is in its line, end excluded; null for a hyperlink of the program's own. */
  | { url: string; range: readonly [number, number] | null }
  | { file: FileLink; range: readonly [number, number] };

/** The link that covers the character at `index` of a line, if any. */
export function findLinkAt(
  text: string,
  index: number,
  fileIndex: FileIndex | null,
): FoundLink | null {
  if (index < 0) return null;
  for (const match of text.matchAll(URL_RE)) {
    const end = match.index + match[0].length;
    if (index >= match.index && index < end) return { url: match[0], range: [match.index, end] };
  }
  const file = findFileLinks(text, fileIndex).find(
    ({ start, end }) => index >= start && index < end,
  );
  return file ? { file, range: [file.start, file.end] } : null;
}

/** A click on a link: addresses open in the browser, or in a panel with Cmd; files with Cmd only. */
export function openTerminalLink(
  event: MouseEvent,
  link: FoundLink,
  paths: TerminalPaths | null,
  server: ServerId,
): void {
  if ("url" in link) openUrl(event, link.url);
  else openFileLink(event, link.file, paths, server);
}
