import { MousePointerClickIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import { terminalPhrase } from "@/lib/browser-control-names";
import { cn } from "@/lib/utils";
import { type BrowserControl, useBrowserControl } from "@/store/browser-control";

import { PANEL_BAR_CLASS } from "./SitePermissionBar";

/** The frame around a controlled tab's panel, drawn over its edges. */
export const CONTROL_FRAME_CLASS =
  "border-warning pointer-events-none absolute inset-0 z-20 border-2";

/** What the indicator says, after "Controlled by …". */
function controlStatus(control: BrowserControl): string {
  return [
    `Controlled by ${terminalPhrase(control.terminalLabel, false)}`,
    ...(control.clientConnected ? [] : ["no client connected"]),
    ...(control.paused ? ["paused on another site"] : []),
  ].join(" · ");
}

function ControlStatus({
  control,
  onStop,
  className,
}: {
  control: BrowserControl;
  onStop: () => void;
  className?: string;
}) {
  return (
    <div role="status" className={className}>
      <MousePointerClickIcon className="text-warning size-3.5 shrink-0" />
      <span className="text-foreground min-w-0 flex-1 truncate text-xs">
        {controlStatus(control)} ·{" "}
        <button
          className="text-link cursor-pointer font-medium underline-offset-2 hover:underline"
          onClick={onStop}
        >
          Stop
        </button>
      </span>
    </div>
  );
}

/**
 * The bar under a controlled tab's toolbar: who controls it, whether a client is connected or
 * control is paused, Stop, and a notice of a refused second connection until it is dismissed. It
 * is Loxel's own, outside the page; while the page fills the window (HTML fullscreen), where it
 * covers the bar, the status is also shown in the top layer, which the page can't cover.
 */
export function BrowserControlIndicator({
  webContentsId,
  webviewRef,
}: {
  webContentsId: number | null;
  /** The panel's webview: while it is the window's fullscreen element, the page fills the window. */
  webviewRef: RefObject<HTMLElement | null>;
}) {
  const control = useBrowserControl(webContentsId);
  if (!control || webContentsId === null) return null;
  const stop = () => window.electronAPI?.stopBrowserControl(webContentsId);
  return (
    <>
      <ControlStatus
        control={control}
        onStop={stop}
        className={cn(PANEL_BAR_CLASS, "bg-warning/10 border-warning/50")}
      />
      {control.refusedConnection && (
        <div role="alert" className={PANEL_BAR_CLASS}>
          <ShieldAlertIcon className="text-warning size-3.5 shrink-0" />
          <span className="text-foreground min-w-0 flex-1 truncate text-xs">
            Another program tried to connect to this tab&apos;s control and was refused
          </span>
          <button
            title="Dismiss"
            aria-label="Dismiss"
            className="text-muted-foreground hover:text-foreground rounded p-0.5"
            onClick={() => window.electronAPI?.dismissBrowserControlNotice(webContentsId)}
          >
            <XIcon className="size-3" />
          </button>
        </div>
      )}
      <FullscreenControlStatus control={control} onStop={stop} webviewRef={webviewRef} />
    </>
  );
}

/** The status in the window's top layer, while the panel's page fills the window. */
function FullscreenControlStatus({
  control,
  onStop,
  webviewRef,
}: {
  control: BrowserControl;
  onStop: () => void;
  webviewRef: RefObject<HTMLElement | null>;
}) {
  const [fillsWindow, setFillsWindow] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const update = () => {
      setFillsWindow(
        webviewRef.current !== null && document.fullscreenElement === webviewRef.current,
      );
      // The top layer stacks in the order elements enter it, and the webview's frame may enter it
      // after this status (the window renderer applies fullscreen on its own schedule), so it goes
      // back on top on every fullscreen change.
      const popover = popoverRef.current;
      if (!popover) return;
      popover.hidePopover();
      popover.showPopover();
    };
    update();
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, [webviewRef]);

  useLayoutEffect(() => {
    if (fillsWindow) popoverRef.current?.showPopover();
  }, [fillsWindow]);

  if (!fillsWindow) return null;
  return (
    <div
      ref={popoverRef}
      popover="manual"
      style={{ top: "0.5rem", left: "50%", maxWidth: "calc(100vw - 2rem)" }}
      className="fixed inset-auto m-0 -translate-x-1/2 overflow-visible border-0 bg-transparent p-0"
    >
      <ControlStatus
        control={control}
        onStop={onStop}
        className="bg-popover border-warning flex items-center gap-2 rounded-lg border-2 px-3 py-1.5 shadow-lg"
      />
    </div>
  );
}
