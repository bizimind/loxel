import { ChevronDownIcon, ListFilterIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  type GroupChoices,
  isGroupShown,
  RESOURCE_GROUPS,
  type ResourceGroup,
} from "@/lib/resource-tree";
import { useUIStore } from "@/store/ui";

/** A choice for every group. */
const choose = (isShown: (id: ResourceGroup) => boolean): GroupChoices =>
  Object.fromEntries(RESOURCE_GROUPS.map(({ id }) => [id, isShown(id)]));

/** Picks which groups of tabs and processes the monitor shows. */
export function GroupFilter({ className }: { className?: string }) {
  const groups = useUIStore((s) => s.resourceMonitorGroups);
  const setGroups = useUIStore((s) => s.setResourceMonitorGroups);
  const [menu, setMenu] = useState<{ x: number; y: number; dialog: HTMLElement | null } | null>(
    null,
  );
  const shownCount = RESOURCE_GROUPS.filter(({ id }) => isGroupShown(groups, id)).length;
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
              checked={isGroupShown(groups, id)}
              closeOnClick={false}
              onCheckedChange={(shown) => setGroups({ [id]: shown })}
            >
              {label}
            </ContextMenuCheckboxItem>
          ))}
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => setGroups(choose((id) => id === "terminals"))}>
            Only Terminals
          </ContextMenuItem>
          <ContextMenuItem onClick={() => setGroups(choose(() => true))}>Show All</ContextMenuItem>
        </ContextMenu>
      )}
    </div>
  );
}
