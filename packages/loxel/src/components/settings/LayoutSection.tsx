import { GripVerticalIcon } from "lucide-react";
import { useCallback, useState } from "react";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { type PanelId, getPanelIcon, getPanelLabel, isSidebarPanel } from "@/store/panel-config";
import { leftPanelOrder, useSettingsStore } from "@/store/settings-store";

/**
 * How new worktrees' left side starts: its panels' order (the top one opens by default) and its
 * width, 0 to keep it closed. The bottom panels (Git, Logs) are not configurable.
 */
export function LayoutSection() {
  const layout = useSettingsStore((s) => s.layout);
  const setLeftZoneDefault = useSettingsStore((s) => s.setLeftZoneDefault);
  const movePanel = useSettingsStore((s) => s.movePanel);
  const panels = leftPanelOrder(layout);
  const leftDefault = layout.zoneDefaults.left;

  const handleSizeChange = (value: string) => {
    const size = Number.parseInt(value, 10);
    if (!Number.isFinite(size) || size < 0) return;
    setLeftZoneDefault(size === 0 ? false : { size, activePanel: panels[0]! });
  };

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-foreground text-sm font-medium">Layout</h3>
        <p className="text-muted-foreground mt-1 text-xs">
          Drag panels to reorder them. The top panel opens by default. Set the width to 0 to keep
          the side closed. Applies to new worktree layouts.
        </p>
      </div>

      <LeftPanelList
        panels={panels}
        size={leftDefault ? leftDefault.size : 0}
        movePanel={movePanel}
        onSizeChange={handleSizeChange}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// The left side's panels, reordered by drag and drop, with its width
// ---------------------------------------------------------------------------

function LeftPanelList({
  panels,
  size,
  movePanel,
  onSizeChange,
}: {
  panels: PanelId[];
  size: number;
  movePanel: (panelId: PanelId, insertIndex: number) => void;
  onSizeChange: (value: string) => void;
}) {
  const [draggedPanel, setDraggedPanel] = useState<PanelId | null>(null);
  /** The index the dragged panel would be dropped at. */
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const isOpen = size > 0;

  const handleDragEnd = useCallback(() => {
    setDraggedPanel(null);
    setDropIndex(null);
  }, []);

  const handleItemDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    if (!draggedPanel) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setDropIndex(e.clientY < rect.top + rect.height / 2 ? index : index + 1);
    e.dataTransfer.dropEffect = "move";
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const panelId = e.dataTransfer.getData("text/plain");
    if (!isSidebarPanel(panelId) || dropIndex === null) return;
    const currentIdx = panels.indexOf(panelId);
    // Past its own place, the rest move up one as it leaves it.
    const index = currentIdx !== -1 && currentIdx < dropIndex ? dropIndex - 1 : dropIndex;
    if (index !== currentIdx) movePanel(panelId, index);
    handleDragEnd();
  };

  return (
    <div
      className="rounded-md bg-[var(--surface-2)]"
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
    >
      <div className="flex items-center justify-between px-3 pt-2.5 pb-1">
        <span className="text-muted-foreground text-[10px] font-medium tracking-wider uppercase">
          Left Panel
        </span>
        <div className="flex items-center gap-1.5">
          <span className="text-muted-foreground text-[10px]">W</span>
          <Input
            type="number"
            aria-label="Left side width"
            value={size}
            onChange={(e) => onSizeChange(e.target.value)}
            min={0}
            max={800}
            placeholder="250"
            className="h-5 w-14 px-1.5 text-center text-[10px]"
          />
        </div>
      </div>

      <div className="flex flex-col px-2 pb-2" data-testid="layout-left-panels">
        {panels.map((panelId, itemIdx) => {
          const Icon = getPanelIcon(panelId);
          const isDragging = draggedPanel === panelId;
          const showIndicatorBefore = dropIndex === itemIdx && !isDragging;
          const showIndicatorAfter =
            dropIndex === itemIdx + 1 && itemIdx === panels.length - 1 && !isDragging;

          return (
            <div key={panelId}>
              {showIndicatorBefore && <DropIndicator />}
              <div
                draggable
                onDragStart={(e) => {
                  setDraggedPanel(panelId);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", panelId);
                }}
                onDragEnd={handleDragEnd}
                onDragOver={(e) => handleItemDragOver(e, itemIdx)}
                className={cn(
                  "flex cursor-grab items-center gap-2 rounded px-2 py-1.5 text-xs active:cursor-grabbing",
                  isDragging && "opacity-30",
                )}
              >
                <GripVerticalIcon className="text-muted-foreground/50 size-3 shrink-0" />
                {Icon && <Icon className="text-muted-foreground size-3.5 shrink-0" />}
                <span className="text-foreground">{getPanelLabel(panelId) ?? panelId}</span>
                {itemIdx === 0 && isOpen && (
                  <span className="bg-primary text-primary-foreground rounded px-1.5 py-0.5 text-[9px] font-medium">
                    Default
                  </span>
                )}
              </div>
              {showIndicatorAfter && <DropIndicator />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DropIndicator() {
  return (
    <div className="flex items-center px-2 py-0.5">
      <div className="bg-primary h-0.5 w-full rounded-full" />
    </div>
  );
}
