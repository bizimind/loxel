import { useEffect } from "react";

/** On the root while the window doesn't have OS focus; the chrome dims (window-chrome.css). */
const WINDOW_BLURRED_ATTR = "data-window-blurred";

/**
 * Marks the root while the Electron BrowserWindow is unfocused, so the chrome dims like a native
 * macOS window's. Tracks OS-level focus via main-process IPC: it stays focused while focus is
 * inside a <webview>, unlike DOM `window.focus`/`blur`, which fire when focus crosses into a guest.
 */
export function useWindowFocusedAttribute(): void {
  useEffect(() => {
    const root = document.documentElement;
    const unsubscribe = window.electronAPI?.onWindowFocusChange((focused) =>
      root.toggleAttribute(WINDOW_BLURRED_ATTR, !focused),
    );
    return () => {
      unsubscribe?.();
      root.removeAttribute(WINDOW_BLURRED_ATTR);
    };
  }, []);
}
