import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

const isElectron = navigator.userAgent.includes("Electron");
const isScreenshot = import.meta.env.VITE_SCREENSHOT === "1";

/**
 * The top of a column beside the editor area (worktree sidebar, tools bars) or of the empty editor
 * area. There is no title bar: the center's tab rows run along the window's top edge, and each side
 * column starts with a cap as tall as a tab row (`--title-row-h`, useWindowControls.ts), so the row
 * reads as one strip of chrome. Caps drag the window (`data-window-drag`, styled in window-chrome.css); the
 * left ones hold the traffic lights.
 */
export function WindowCap({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <div
      className={cn("relative shrink-0", className)}
      style={{ height: "var(--title-row-h, 36px)" }}
      data-window-drag
    >
      {children}
    </div>
  );
}

/**
 * Electron draws the real traffic lights over the window's top-left corner; a screenshot taken in a
 * browser gets fakes in the same place, above whatever column is there.
 */
export function ScreenshotTrafficLights() {
  if (!isScreenshot || isElectron) return null;
  return (
    <div className="fixed top-[18px] left-3 z-20 flex -translate-y-1/2 items-center gap-[6px]">
      <div className="size-3 rounded-full bg-[#ED6158]" />
      <div className="size-3 rounded-full bg-[#FCC02E]" />
      <div className="size-3 rounded-full bg-[#5FC038]" />
    </div>
  );
}
