import { type LucideIcon, XIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * What every panel header shares, the tool panels' (ToolPanelHeader) and the app panels'
 * (AppPanelHeader): one row of a fixed height, the panel's icon on a tile and its title, then its
 * own controls and Close, with a hairline under it. Panels differ only in the controls they add, so
 * switching between them doesn't move their content. The tile shows which panel has focus.
 */

/** The header row's layout; its height is the caller's. */
export const PANEL_HEADER_ROW =
  "border-border/60 flex shrink-0 items-center gap-1 border-b pt-0.5 pr-2 pl-3";

/**
 * The look of a header's buttons: ghost, a squircle on hover. Text buttons add `px-2 text-xs`, and
 * `min-w-0 shrink` with their label in a `truncate` span when it may not fit beside the title.
 */
export const PANEL_HEADER_BUTTON =
  "text-muted-foreground hover:text-foreground hover:bg-foreground/8 focus-visible:ring-ring corner-superellipse flex h-6 shrink-0 items-center justify-center gap-1 rounded-lg outline-none focus-visible:ring-1 disabled:pointer-events-none disabled:opacity-40";

/**
 * The panel's icon (its toolbar button's) on a tile, its title, and a count of what it lists. The
 * tile gets a ring while focus is in the panel (window-chrome.css).
 */
export function PanelHeaderTitle({
  Icon,
  title,
  count,
}: {
  Icon: LucideIcon;
  title: string;
  count?: number;
}) {
  return (
    <>
      <span
        aria-hidden
        className="panel-header-tile bg-foreground/8 text-foreground corner-superellipse mr-1 flex size-5 shrink-0 items-center justify-center rounded-md"
      >
        <Icon className="size-3" strokeWidth={2.5} />
      </span>
      <h2 className="text-foreground shrink-0 text-[13px] font-semibold">{title}</h2>
      {count !== undefined && count > 0 && (
        <span className="text-muted-foreground ml-0.5 shrink-0 text-xs tabular-nums">{count}</span>
      )}
      <div className="min-w-2 flex-1" />
    </>
  );
}

/** An icon button of a panel's header. */
export function PanelHeaderButton({
  label,
  Icon,
  onClick,
  disabled,
}: {
  label: string;
  Icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cn(PANEL_HEADER_BUTTON, "w-6")}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon className="size-3.5" />
    </button>
  );
}

/** A header's last button, closing its panel. */
export function PanelHeaderClose({ onClose }: { onClose: () => void }) {
  return <PanelHeaderButton label="Close" Icon={XIcon} onClick={onClose} />;
}
