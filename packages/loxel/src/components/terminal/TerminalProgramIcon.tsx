import { SquareTerminalIcon } from "lucide-react";

import { TabKindBadge } from "@/components/dockview/tab-kind-badge";
import { TERMINAL_PROGRAMS } from "@/lib/terminal-programs";
import { cn } from "@/lib/utils";

/** The logo of a program of `TERMINAL_PROGRAMS`, in the version for the theme. */
export function ProgramLogo({ program, className }: { program: string; className?: string }) {
  const icon = TERMINAL_PROGRAMS.get(program)?.icon;
  if (!icon) return null;
  if (typeof icon === "string") return <img src={`./${icon}`} alt="" className={className} />;
  return (
    <>
      <img src={`./${icon.dark}`} alt="" className={cn(className, "not-dark:hidden")} />
      <img src={`./${icon.light}`} alt="" className={cn(className, "dark:hidden")} />
    </>
  );
}

/**
 * The icon of a terminal: the logo of the known program it runs, with a badge that tells it from a
 * file or a page with the same logo. Any other terminal has the plain icon.
 */
export function TerminalProgramIcon({
  program,
  className,
}: {
  program: string | null | undefined;
  className?: string;
}) {
  const size = cn("size-3.5", className);
  const known = program ? TERMINAL_PROGRAMS.get(program) : undefined;
  if (!program || !known) return <SquareTerminalIcon className={cn("shrink-0", size)} />;
  const { name } = known;
  return (
    <span
      className="relative mr-px block shrink-0"
      data-program={program}
      role="img"
      aria-label={name}
      title={name}
    >
      <ProgramLogo program={program} className={size} />
      <TabKindBadge kind="terminal" />
    </span>
  );
}
