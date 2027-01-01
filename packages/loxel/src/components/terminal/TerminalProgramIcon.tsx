import { SquareTerminalIcon } from "lucide-react";

import { TabKindBadge } from "@/components/dockview/tab-kind-badge";
import { TERMINAL_PROGRAMS } from "@/lib/terminal-programs";

/**
 * The icon of a terminal: the logo of the known program it runs, with a badge that tells it from a
 * file or a page with the same logo. Any other terminal has the plain icon.
 */
export function TerminalProgramIcon({ program }: { program: string | null | undefined }) {
  const known = program ? TERMINAL_PROGRAMS.get(program) : undefined;
  if (!known) return <SquareTerminalIcon className="size-3.5" />;
  const { icon, name } = known;
  return (
    <span
      className="relative mr-px block"
      data-program={program}
      role="img"
      aria-label={name}
      title={name}
    >
      {typeof icon === "string" ? (
        <img src={`./${icon}`} alt="" className="size-3.5" />
      ) : (
        <>
          <img src={`./${icon.dark}`} alt="" className="size-3.5 not-dark:hidden" />
          <img src={`./${icon.light}`} alt="" className="size-3.5 dark:hidden" />
        </>
      )}
      <TabKindBadge kind="terminal" />
    </span>
  );
}
