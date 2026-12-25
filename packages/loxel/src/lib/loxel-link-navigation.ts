/** Follows the links to a worktree or tab that main hands over (`browser-loxel-links.ts`). */
import { useEffect } from "react";

import { loxelLinkSchema } from "@/loxel-link";

import { frontendLog } from "./frontend-logger";
import { showLinked } from "./open-path";

const log = frontendLog.child("ui");

/** Mounted once per window. */
export function useLoxelLinks(): void {
  useEffect(
    () =>
      window.electronAPI?.onFollowLoxelLink((value) => {
        const link = loxelLinkSchema.safeParse(value);
        if (link.success) void showLinked(link.data);
        else log.warn("Ignoring malformed Loxel link", { error: link.error.message });
      }),
    [],
  );
}
