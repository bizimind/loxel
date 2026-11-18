import type { ReactNode } from "react";

/**
 * An app-wide side of the window, drawn as a slab apart from the worktree's layout (index.css):
 * on the right the right tools bar and the app panel column beside it, flush with the window's
 * edge; on the left the app panel column alone, there while it shows a panel. A step lighter than
 * the chrome, a gap off the worktree's cards, rounded toward them, and the app panel lies on it
 * with no card.
 */
export function AppScope({ side, children }: { side: "left" | "right"; children: ReactNode }) {
  return (
    <div className="app-scope flex shrink-0" data-side={side}>
      {children}
    </div>
  );
}
