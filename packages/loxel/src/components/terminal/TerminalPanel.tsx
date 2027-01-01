/** A terminal panel's content: drawn from streamed screens with "Fast Rendering" on, else by xterm.js. */
import { type ComponentProps, useCallback, useState } from "react";

import { useSettingsStore } from "@/store/settings-store";

import { ScreenTerminal } from "./ScreenTerminal";
import { Terminal } from "./Terminal";

export function TerminalPanel(props: ComponentProps<typeof Terminal>) {
  const { terminalId, cwd, panelApi } = props;
  const isFast = useSettingsStore((s) => s.terminal.fastRendering);
  /** The terminal that cannot be drawn from screens, such as one an older terminal host runs. */
  const [unavailableFor, setUnavailableFor] = useState<string | null>(null);
  const onUnavailable = useCallback(() => setUnavailableFor(terminalId), [terminalId]);
  if (!isFast || unavailableFor === terminalId) return <Terminal {...props} />;
  return (
    <ScreenTerminal
      terminalId={terminalId}
      cwd={cwd}
      panelApi={panelApi}
      onUnavailable={onUnavailable}
    />
  );
}
