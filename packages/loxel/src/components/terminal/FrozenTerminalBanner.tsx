import { SnowflakeIcon } from "lucide-react";

import { usePanelServer } from "@/components/dockview/panel-context";
import { Button } from "@/components/ui/button";
import { resumeTerminal } from "@/lib/resume-terminal";
import { useRunningTerminals } from "@/queries/use-running-terminals";

/** Says why a frozen terminal ignores typing, and resumes it. It lies over the terminal's screen. */
export function FrozenTerminalBanner({ terminalId }: { terminalId: string }) {
  const server = usePanelServer();
  const isFrozen = useRunningTerminals()?.some(({ id, isFrozen }) => id === terminalId && isFrozen);
  if (!isFrozen) return null;
  return (
    <div
      role="status"
      className="bg-popover text-popover-foreground border-border absolute inset-x-3 bottom-3 z-10 mx-auto flex max-w-lg items-center gap-3 rounded-md border px-3 py-2 text-xs shadow-lg"
    >
      <SnowflakeIcon className="text-link size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="font-medium">This terminal is frozen.</span> Everything in it is paused,
        and typing does nothing until you resume it.
      </span>
      <Button size="sm" onClick={() => void resumeTerminal(server, terminalId)}>
        Resume
      </Button>
    </div>
  );
}
