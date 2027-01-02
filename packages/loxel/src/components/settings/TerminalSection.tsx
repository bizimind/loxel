import { useCallback, useEffect, useState } from "react";

import {
  AGENT_TERMINAL_POLICY_LABELS,
  AgentTerminalPolicySchema,
} from "@/api/agent-terminal-model";
import * as api from "@/api/client";
import { localServerId } from "@/api/local-server";
import type { NotificationSequence } from "@/api/ws-protocol";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { showToast } from "@/components/ui/toast";
import { pathName } from "@/lib/project-file-helpers";
import { WHEN_QUITTING_LABELS, WhenQuittingSchema } from "@/lib/quit-terminals";
import { useAgentTerminalsStore } from "@/store/agent-terminals";
import { DEFAULT_TERMINAL_SCROLLBACK, useSettingsStore } from "@/store/settings-store";

export function TerminalSection() {
  const scrollbackLines = useSettingsStore((s) => s.terminal.scrollbackLines);
  const notificationSequences = useSettingsStore((s) => s.terminal.notificationSequences);
  const activatePythonEnv = useSettingsStore((s) => s.terminal.activatePythonEnv);
  const whenQuitting = useSettingsStore((s) => s.terminal.whenQuitting);
  const bidiText = useSettingsStore((s) => s.terminal.bidiText);
  const fastRendering = useSettingsStore((s) => s.terminal.fastRendering);
  const updateTerminal = useSettingsStore((s) => s.updateTerminal);

  // Local string state allows free typing; commit to store on blur.
  const [localValue, setLocalValue] = useState(String(scrollbackLines));

  // Sync local state when the store value changes externally (e.g. cancel/revert).
  useEffect(() => setLocalValue(String(scrollbackLines)), [scrollbackLines]);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setLocalValue(e.target.value);
  }, []);

  const handleBlur = useCallback(() => {
    const value = Number.parseInt(localValue, 10);
    if (Number.isFinite(value) && value >= 1000 && value <= 100_000) {
      updateTerminal({ scrollbackLines: value });
    } else {
      setLocalValue(String(scrollbackLines));
    }
  }, [localValue, scrollbackLines, updateTerminal]);

  const toggleSequence = useCallback(
    (key: NotificationSequence) => {
      updateTerminal({
        notificationSequences: { ...notificationSequences, [key]: !notificationSequences[key] },
      });
    },
    [notificationSequences, updateTerminal],
  );

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-foreground text-sm font-medium">Terminal</h3>
        <p className="text-muted-foreground mt-1 text-xs">Configure terminal behavior.</p>
      </div>

      <div className="space-y-1.5">
        <label className="text-muted-foreground text-xs">Scrollback Lines</label>
        <p className="text-muted-foreground text-[10px]">
          Maximum number of lines kept in terminal history. Default:{" "}
          {DEFAULT_TERMINAL_SCROLLBACK.toLocaleString()}.
        </p>
        <Input
          type="number"
          value={localValue}
          onChange={handleChange}
          onBlur={handleBlur}
          min={1000}
          max={100000}
          step={1000}
          className="h-8 w-32 text-xs"
        />
      </div>

      <div className="space-y-1.5">
        <label className="text-muted-foreground text-xs">Notification Sequences</label>
        <p className="text-muted-foreground text-[10px]">
          Detect notification escape sequences from terminal processes. Shows a badge on terminal
          tabs and worktree icons when a background terminal sends a notification.
        </p>
        <div className="space-y-2 pt-1">
          <NotificationToggle
            checked={notificationSequences.osc9}
            onChange={() => toggleSequence("osc9")}
            label="OSC 9"
            description="iTerm2 style"
          />
          <NotificationToggle
            checked={notificationSequences.osc777}
            onChange={() => toggleSequence("osc777")}
            label="OSC 777"
            description="rxvt-unicode style"
          />
          <NotificationToggle
            checked={notificationSequences.osc99}
            onChange={() => toggleSequence("osc99")}
            label="OSC 99"
            description="Kitty style"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <label className="text-muted-foreground text-xs">Activate Python Environment</label>
          <Switch
            checked={activatePythonEnv}
            onCheckedChange={(checked) => updateTerminal({ activatePythonEnv: checked })}
            className="ml-auto"
          />
        </div>
        <p className="text-muted-foreground text-[10px]">
          Start new terminals with the worktree&apos;s Python virtual environment active, the one
          the Python language server uses. Open terminals keep their environment.
        </p>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="terminal-when-quitting" className="text-muted-foreground text-xs">
          When Quitting Loxel
        </label>
        <p className="text-muted-foreground text-[10px]">
          What Quit Loxel (Cmd+Q) does to your terminals. Kept terminals go on running while Loxel
          is closed and reconnect when it opens again. Cmd+Alt+Q keeps them, or ends them when Cmd+Q
          keeps them.
        </p>
        <select
          id="terminal-when-quitting"
          value={whenQuitting}
          onChange={(e) => {
            const parsed = WhenQuittingSchema.safeParse(e.target.value);
            if (parsed.success) updateTerminal({ whenQuitting: parsed.data });
          }}
          className="border-input bg-background text-foreground block h-7 rounded border px-1 text-xs"
        >
          {WhenQuittingSchema.options.map((choice) => (
            <option key={choice} value={choice}>
              {WHEN_QUITTING_LABELS[choice]}
            </option>
          ))}
        </select>
      </div>

      <AgentTerminalsSetting />

      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <label className="text-muted-foreground text-xs">Bidirectional Text</label>
          <Switch
            checked={bidiText}
            onCheckedChange={(checked) => updateTerminal({ bidiText: checked })}
            className="ml-auto"
          />
        </div>
        <p className="text-muted-foreground text-[10px]">
          Show right-to-left text, such as Hebrew and Arabic, in reading order. Copied text is
          unchanged. Turn off for programs that already reorder it themselves, such as Emacs.
        </p>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <label className="text-muted-foreground text-xs">Fast Rendering (Preview)</label>
          <Switch
            checked={fastRendering}
            onCheckedChange={(checked) => updateTerminal({ fastRendering: checked })}
            className="ml-auto"
          />
        </div>
        <p className="text-muted-foreground text-[10px]">
          Keep Loxel smooth with many busy terminals on screen: they are drawn in the background,
          and hidden ones use no resources. Applies to open terminals at once. Terminals started
          before an update may need a restart.
        </p>
      </div>
    </div>
  );
}

/**
 * "When an Agent Starts a Terminal": what a coding agent's `loxel terminal` does, and the worktrees
 * where the user chose to always run them.
 */
function AgentTerminalsSetting() {
  const policy = useSettingsStore((s) => s.terminal.agentTerminals);
  const updateTerminal = useSettingsStore((s) => s.updateTerminal);
  const alwaysWorktrees = useAgentTerminalsStore((s) => s.alwaysWorktrees);

  return (
    <div className="space-y-1.5">
      <label htmlFor="terminal-agent-terminals" className="text-muted-foreground text-xs">
        When an Agent Starts a Terminal
      </label>
      <p className="text-muted-foreground text-[10px]">
        What happens when a coding agent runs <code>loxel terminal</code>: start it at once, ask you
        first, or refuse. Your own <code>loxel terminal</code> commands always run. This keeps
        agents polite; it is not a sandbox, since any program running as you can start a shell
        anyway.
      </p>
      <select
        id="terminal-agent-terminals"
        value={policy}
        onChange={(e) => {
          const parsed = AgentTerminalPolicySchema.safeParse(e.target.value);
          if (parsed.success) updateTerminal({ agentTerminals: parsed.data });
        }}
        className="border-input bg-background text-foreground block h-7 rounded border px-1 text-xs"
      >
        {AgentTerminalPolicySchema.options.map((choice) => (
          <option key={choice} value={choice}>
            {AGENT_TERMINAL_POLICY_LABELS[choice]}
          </option>
        ))}
      </select>
      {alwaysWorktrees.length > 0 && (
        <div className="flex items-center gap-2 pt-1">
          <span
            className="text-muted-foreground min-w-0 truncate text-[10px]"
            title={alwaysWorktrees.join("\n")}
          >
            Always run in: {alwaysWorktrees.map(pathName).join(", ")}
          </span>
          <Button
            variant="outline"
            size="xs"
            className="ml-auto shrink-0"
            onClick={() => {
              // The list is the window's own server's (its `agent_terminals_changed`).
              api.clearAgentTerminalWorktrees(localServerId()).catch((err: unknown) => {
                showToast(`Could not clear: ${err instanceof Error ? err.message : String(err)}`);
              });
            }}
          >
            Clear
          </Button>
        </div>
      )}
    </div>
  );
}

function NotificationToggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
  description: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-foreground text-xs">{label}</span>
      <span className="text-muted-foreground text-[10px]">({description})</span>
      <Switch checked={checked} onCheckedChange={onChange} className="ml-auto" />
    </div>
  );
}
