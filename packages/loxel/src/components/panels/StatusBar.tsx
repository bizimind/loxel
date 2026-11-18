import { AlertCircleIcon, ArrowDownIcon, ArrowUpIcon, GitBranchIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ConnectionIndicator } from "@/components/panels/ConnectionIndicator";
import { UpdateIndicator } from "@/components/panels/UpdateIndicator";
import { BottomPanelChips } from "@/components/tools-bar/BottomPanelChips";
import { Badge } from "@/components/ui/badge";
import { KeyBindingDisplay } from "@/components/ui/key-binding-display";
import { toolchainStatusItems } from "@/lib/toolchain-status-items";
import { useStatusQuery } from "@/queries/use-repo-queries";
import { toKeyBinding } from "@/store/keybindings/key-combo";
import { usePendingChordStore } from "@/store/keybindings/pending-chord";

import { IndentationStatus } from "./IndentationStatus";
import { LanguageServerStatus } from "./LanguageServerStatus";
import { RepoTrustStatus } from "./RepoTrustStatus";

/** A status bar item in words, as the connection and update indicators show here. */
const TEXT_CHIP =
  "focus-visible:ring-ring relative flex h-[18px] cursor-pointer items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2";

/** The connection and update states, in words: the status bar is where the window says so. */
function AppStateChips() {
  return (
    <>
      <ConnectionIndicator className={TEXT_CHIP} labeled />
      <UpdateIndicator className={TEXT_CHIP} labeled />
    </>
  );
}

/** Shows the keystrokes of a chord in progress, like "⌘\ … waiting for the next key". */
function PendingChordIndicator() {
  const steps = usePendingChordStore((s) => s.steps);
  if (steps.length === 0) return null;
  return (
    <div className="text-foreground flex items-center gap-1.5">
      <KeyBindingDisplay binding={toKeyBinding(steps)} />
      <span className="text-muted-foreground">… waiting for the next key (Esc to cancel)</span>
    </div>
  );
}

/** The status bar's row: its surface and height, holding `children`. Home shows it empty. */
export function StatusBarRow({ children }: { children?: ReactNode }) {
  return (
    <div className="bg-card text-muted-foreground flex h-6 shrink-0 items-center gap-3 px-3 text-xs">
      {children}
    </div>
  );
}

export function StatusBar() {
  const { data: status, isLoading, error } = useStatusQuery();

  if (error) {
    return (
      <div className="border-border bg-destructive/10 text-destructive flex h-6 items-center gap-2 border-t px-3 text-xs">
        <AlertCircleIcon className="size-3.5" />
        {error.message}
        {/* The bottom panels stay reachable, Logs above all when the status fails */}
        <BottomPanelChips />
        <div className="flex-1" />
        <AppStateChips />
        <PendingChordIndicator />
      </div>
    );
  }

  return (
    <StatusBarRow>
      {/* Branch info */}
      {status && (
        <>
          <div className="flex items-center gap-1.5">
            <GitBranchIcon className="size-3.5" />
            <span className="text-foreground font-medium">{status.branch ?? "detached"}</span>
          </div>

          {/* Upstream tracking */}
          {status.upstream && (
            <div className="flex items-center gap-2">
              {status.ahead > 0 && (
                <span className="flex items-center gap-0.5">
                  <ArrowUpIcon className="size-3" />
                  {status.ahead}
                </span>
              )}
              {status.behind > 0 && (
                <span className="flex items-center gap-0.5">
                  <ArrowDownIcon className="size-3" />
                  {status.behind}
                </span>
              )}
              <span className="text-muted-foreground">{status.upstream}</span>
            </div>
          )}
        </>
      )}

      {/* The bottom panels' toggles, after the branch they belong with */}
      <BottomPanelChips />

      <div className="flex-1" />

      <AppStateChips />

      {status && (
        <>
          {/* Working tree status */}
          <div className="flex items-center gap-2">
            {status.staged.length > 0 && (
              <Badge variant="default" className="h-4 px-1.5 text-[10px]">
                {status.staged.length} staged
              </Badge>
            )}
            {status.unstaged.length > 0 && (
              <Badge
                variant="secondary"
                // Light tints the counts with the file trees' git status colors
                className="bg-vcs-modified/10 text-vcs-modified dark:bg-secondary dark:text-secondary-foreground h-4 px-1.5 text-[10px] not-dark:font-semibold"
              >
                {status.unstaged.length} modified
              </Badge>
            )}
            {status.untracked.length > 0 && (
              <Badge
                variant="outline"
                className="bg-vcs-untracked/10 text-vcs-untracked dark:text-foreground dark:border-border h-4 border-transparent px-1.5 text-[10px] not-dark:font-semibold dark:bg-transparent"
              >
                {status.untracked.length} untracked
              </Badge>
            )}
            {status.conflicted.length > 0 && (
              <Badge variant="destructive" className="h-4 px-1.5 text-[10px]">
                {status.conflicted.length} conflicts
              </Badge>
            )}
          </div>
        </>
      )}

      <IndentationStatus />

      {toolchainStatusItems.map(({ toolchain, StatusItem }) => (
        <StatusItem key={toolchain.id} />
      ))}

      <LanguageServerStatus />

      <RepoTrustStatus />

      <PendingChordIndicator />

      {/* Loading indicator */}
      {isLoading && (
        <div className="text-muted-foreground flex items-center gap-1.5">
          <div className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
          Loading...
        </div>
      )}
    </StatusBarRow>
  );
}
