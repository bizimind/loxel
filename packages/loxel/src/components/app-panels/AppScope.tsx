import type { ReactNode } from "react";

/**
 * The app-wide right side of the window, drawn as a slab apart from the worktree's layout
 * (app-panels.css): the app panel column and the right tools bar beside it, flush with the window's
 * edge. A step lighter than the chrome, a gap off the worktree's cards, and the app panel lies on
 * it with no card.
 */
export function AppScope({ children }: { children: ReactNode }) {
  return <div className="app-scope flex shrink-0">{children}</div>;
}
