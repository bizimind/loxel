import { ChevronDownIcon, ListFilterIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { RESOURCE_GROUPS, type ResourceGroup } from "@/lib/resource-tree";
import { useUIStore } from "@/store/ui";

const NOT_TERMINALS = RESOURCE_GROUPS.map(({ id }) => id).filter((id) => id !== "terminals");

/** Picks which groups of tabs and processes the monitor shows. */
export function GroupFilter({ className }: { className?: string }) {
  const hidden = useUIStore((s) => s.resourceMonitorHidden);
  const setHidden = useUIStore((s) => s.setResourceMonitorHidden);
  const [menu, setMenu] = useState<{ x: number; y: number; dialog: HTMLElement | null } | null>(
    null,
  );
  const toggle = (group: ResourceGroup, shown: boolean) =>
    setHidden(shown ? hidden.filter((id) => id !== group) : [...hidden, group]);
  const shownCount = RESOURCE_GROUPS.filter(({ id }) => !hidden.includes(id)).length;
  return (
    <div className={className}>
      <Button
        variant="outline"
        size="xs"
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onClick={(e) => {
          const { left, bottom } = e.currentTarget.getBoundingClientRect();
          setMenu({ x: left, y: bottom + 4, dialog: e.currentTarget.closest("dialog") });
        }}
      >
        <ListFilterIcon />
        Show
        <span className="text-muted-foreground font-normal">
          {shownCount} of {RESOURCE_GROUPS.length}
        </span>
        <ChevronDownIcon />
      </Button>
      {menu && (
        <ContextMenu
          open
          onOpenChange={(open) => !open && setMenu(null)}
          position={menu}
          container={menu.dialog}
        >
          {RESOURCE_GROUPS.map(({ id, label }) => (
            <ContextMenuCheckboxItem
              key={id}
              checked={!hidden.includes(id)}
              closeOnClick={false}
              onCheckedChange={(shown) => toggle(id, shown)}
            >
              {label}
            </ContextMenuCheckboxItem>
          ))}
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => setHidden(NOT_TERMINALS)}>Only Terminals</ContextMenuItem>
          <ContextMenuItem onClick={() => setHidden([])}>Show All</ContextMenuItem>
        </ContextMenu>
      )}
    </div>
  );
}
