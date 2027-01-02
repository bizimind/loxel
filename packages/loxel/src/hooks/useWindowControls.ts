import { useEffect } from "react";

import { useWindowFullScreen } from "./useWindowFullScreen";
import { useZoomFactor } from "./useZoomFactor";

const isElectron = navigator.userAgent.includes("Electron");
const isScreenshot = import.meta.env.VITE_SCREENSHOT === "1";

/**
 * Width in screen points that the macOS traffic lights (positioned via `trafficLightPosition` in
 * electron/main.ts) take from the window's top-left corner, with their margin.
 */
const TRAFFIC_LIGHTS_INSET_PX = 80;
/** The title row's height at zoom 1, and the least it covers in screen points at any zoom. */
const TITLE_ROW_PX = 36;
/** Where the sidebar toggle goes with no traffic lights (fullscreen, a browser). */
const EDGE_PX = 8;
/** The sidebar toggle's button, and the space after it. */
export const SIDEBAR_TOGGLE_PX = 28;
export const SIDEBAR_TOGGLE_HEIGHT_PX = 28;
/** The least gap above the toggle, where zoomed in it can no longer center on the lights. */
const TOGGLE_MIN_TOP_PX = 2;
const AFTER_TOGGLE_PX = 6;

/** The CSS variable on the root holding the title row's height (WindowCap, the top tab rows). */
const TITLE_ROW_VAR = "--title-row-h";

/**
 * The controls at the start of the window's title row, in CSS px: the traffic lights, then the
 * sidebar toggle at `toggleLeft`/`toggleTop`, together covering `inset` from the window's left edge
 * (a tab row starting there keeps clear). The traffic lights ignore page zoom, so the space they
 * take is divided by the zoom factor: the title row (`titleRow`) never gets shorter than they need
 * when zoomed out, and the toggle stays centered on their line. macOS hides them in native
 * fullscreen (they only appear in the slide-down title bar); screenshot mode always draws them.
 */
export function useWindowControls(): {
  toggleLeft: number;
  toggleTop: number;
  inset: number;
  titleRow: number;
} {
  const fullScreen = useWindowFullScreen();
  const zoom = useZoomFactor();
  const trafficLights = isScreenshot || (isElectron && !fullScreen);
  const toggleLeft = trafficLights ? TRAFFIC_LIGHTS_INSET_PX / zoom : EDGE_PX;
  // The traffic lights' line is the middle of the title row at zoom 1, in screen points.
  const lightsCenter = TITLE_ROW_PX / 2 / zoom;
  return {
    toggleLeft,
    toggleTop: Math.max(TOGGLE_MIN_TOP_PX, lightsCenter - SIDEBAR_TOGGLE_HEIGHT_PX / 2),
    inset: toggleLeft + SIDEBAR_TOGGLE_PX + AFTER_TOGGLE_PX,
    titleRow: Math.max(TITLE_ROW_PX, TITLE_ROW_PX / zoom),
  };
}

/** Keeps the title row's height on the root (`--title-row-h`) for the CSS that sizes the row. */
export function useTitleRowSync(): void {
  const { titleRow } = useWindowControls();
  useEffect(() => {
    document.documentElement.style.setProperty(TITLE_ROW_VAR, `${titleRow}px`);
  }, [titleRow]);
}
