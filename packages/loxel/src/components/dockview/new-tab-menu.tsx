import type { IDockviewHeaderActionsProps } from "dockview-react";
import { PlusIcon } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { KeyBindingDisplay } from "@/components/ui/key-binding-display";
import { getBindingsForAction, useKeybindingStore } from "@/store/keybindings/keybinding-store";
import { QUICKSTART_PANELS } from "@/store/panel-config";
import { useWorktreeStore } from "@/store/worktrees";

/**
 * The + after a center group's tabs: a menu of the panels to open as a new tab in that group, the
 * empty editor area's quickstart rows (Home lists only those that need no worktree).
 */
export function NewTabMenu({ group }: Pick<IDockviewHeaderActionsProps, "group">) {
  const hasWorktree = useWorktreeStore((s) => s.activeWorktree !== null);
  // Only what the shown keys depend on, so other changes to the store don't re-render every group's
  const activeTemplate = useKeybindingStore((s) => s.activeTemplate);
  const overrides = useKeybindingStore((s) => s.overrides);
  const panels = hasWorktree
    ? QUICKSTART_PANELS
    : QUICKSTART_PANELS.filter((def) => !def.needsWorktree);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        title="New Tab"
        aria-label="New Tab"
        className="new-tab-button text-muted-foreground hover:text-foreground hover:bg-muted data-popup-open:bg-muted data-popup-open:text-foreground focus-visible:ring-ring corner-superellipse flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-none focus-visible:ring-1"
      >
        <PlusIcon className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="w-56">
        {panels.map((def) => {
          const binding = def.actionId
            ? getBindingsForAction({ activeTemplate, overrides }, def.actionId)[0]
            : undefined;
          return (
            <DropdownMenuItem
              key={def.type}
              onClick={() => {
                // New panels open as a tab of the active panel's group: make it this group.
                group.activePanel?.api.setActive();
                window.dispatchEvent(new CustomEvent(def.createEvent));
              }}
            >
              <def.icon className="size-3.5" />
              <span>{def.quickstartLabel}</span>
              {binding && (
                <DropdownMenuShortcut className="tracking-normal">
                  <KeyBindingDisplay binding={binding} />
                </DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
