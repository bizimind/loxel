/**
 * Thin main-thread React shell for the worker-based GPU terminal renderer.
 *
 * The main thread owns ONLY:
 * - One `<canvas>` transferred to the window's single `TerminalRenderWorker` via
 *   `transferControlToOffscreen()`
 * - One hidden `<textarea>` for native keyboard, dead keys, IME composition, and bracketed paste
 * - Pointer & wheel event forwarding to the worker
 * - A lightweight screen-reader DOM text mirror (`role="region"`, `aria-live="polite"`) updated
 *   ONLY for the focused terminal (C8)
 * - FindBar wired to host-side full-history search + FrozenTerminalBanner
 *
 * Hidden terminals transition immediately to `long_hidden` so the host sends 0 bytes and the
 * worker releases their grid memory (B2 = 0 B, B3 <= 50 KB).
 */
import type { DockviewPanelApi } from "dockview-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { MODE_BRACKETED_PASTE, MODE_FOCUS_REPORTING } from "@/api/terminal-screen-protocol";
import { usePanelServer, usePanelWorktree } from "@/components/dockview/panel-context";
import { FindBar } from "@/components/ui/find-bar";
import { usePanelFind } from "@/hooks/usePanelFind";
import { usePanelFocusHandler } from "@/hooks/usePanelFocusHandler";
import { copyToClipboard } from "@/lib/clipboard";
import { toHexColor } from "@/lib/css-color";
import { resolveFont } from "@/lib/font-settings";
import { resolveTheme, xtermColorOptions } from "@/lib/loxel-theme";
import { openPath } from "@/lib/open-path";
import { notifyPanelReady } from "@/lib/panel-focus";
import { readThemeTokens } from "@/lib/theme-stylesheet";
import { WINDOW_ID } from "@/lib/window-id";
import { useFileIndexQuery } from "@/queries/use-file-index";
import { useSettingsStore } from "@/store/settings-store";
import { useUIStore } from "@/store/ui";

import { FrozenTerminalBanner } from "../FrozenTerminalBanner";
import { terminalEndMessage, terminalNoticeMessage } from "../terminal-end-message";
import type { GpuTerminalTheme } from "./color-contrast";
import { translateTerminalKeyEvent } from "./key-encoder";
import { fontConfigFromResolved, terminalWorkerClient } from "./worker-client";

/** Leading + trailing throttle interval for host PTY `SIGWINCH` during continuous border drags. */
const PTY_RESIZE_THROTTLE_MS = 32;

function isOnScreen(panelApi: DockviewPanelApi): boolean {
  return panelApi.isVisible && panelApi.group.api.isVisible;
}

function resolveRelativePath(base: string, rel: string): string {
  const parts = [...base.split("/"), ...rel.split("/")];
  const out: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return base.startsWith("/") ? `/${out.join("/")}` : out.join("/");
}

function openUrl(url: string, metaKey: boolean): void {
  try {
    const { protocol } = new URL(url);
    if (protocol !== "https:" && protocol !== "http:") return;
  } catch {
    return;
  }
  if (metaKey) {
    window.dispatchEvent(new CustomEvent("loxel-create-browser", { detail: { url } }));
  } else {
    window.open(url);
  }
}

export function buildGpuTheme(colorTheme: ReturnType<typeof resolveTheme>): {
  gpuTheme: GpuTerminalTheme;
  backgroundCss: string;
} {
  const surface = readThemeTokens(colorTheme, ["editor-surface"])["editor-surface"] ?? "";
  const { theme, minimumContrastRatio } = xtermColorOptions(colorTheme, toHexColor(surface));
  const bg = toHexColor(theme.background ?? "#1e1e1e");
  const fg = toHexColor(theme.foreground ?? "#e5e5e5");
  const ansi = [
    theme.black,
    theme.red,
    theme.green,
    theme.yellow,
    theme.blue,
    theme.magenta,
    theme.cyan,
    theme.white,
    theme.brightBlack,
    theme.brightRed,
    theme.brightGreen,
    theme.brightYellow,
    theme.brightBlue,
    theme.brightMagenta,
    theme.brightCyan,
    theme.brightWhite,
  ].map((c) => (c ? toHexColor(c) : "#888888"));

  return {
    backgroundCss: bg,
    gpuTheme: {
      foreground: fg,
      background: bg,
      cursor: toHexColor(theme.cursor ?? fg),
      cursorAccent: toHexColor(theme.cursorAccent ?? bg),
      selectionBackground: theme.selectionBackground ?? "rgba(96, 165, 250, 0.35)",
      ansi,
      minimumContrastRatio,
    },
  };
}

export interface GpuTerminalProps {
  terminalId: string;
  cwd?: string;
  panelApi: DockviewPanelApi;
}

export function GpuTerminal({ terminalId, cwd, panelApi }: GpuTerminalProps) {
  const panelWorktree = usePanelWorktree();
  const panelWorktreePath = panelWorktree?.path ?? null;
  const server = usePanelServer();
  const serverRef = useRef(server);
  serverRef.current = server;

  const darkMode = useUIStore((s) => s.darkMode);
  const colorTheme = useSettingsStore((s) => resolveTheme(s.themes, darkMode));
  const { gpuTheme, backgroundCss } = useMemo(() => buildGpuTheme(colorTheme), [colorTheme]);
  const font = useSettingsStore(useShallow((s) => resolveFont(s.fonts, "terminal")));
  const bidiText = useSettingsStore((s) => s.terminal.bidiText);
  const forceWebGL2 = useSettingsStore((s) => s.terminal.gpuForceWebGL2);
  const scrollbackLines = useSettingsStore((s) => s.terminal.scrollbackLines);

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const canvasElRef = useRef<HTMLCanvasElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modesRef = useRef(0);
  const focusedRef = useRef(false);
  const exitedRef = useRef(false);
  const composingRef = useRef(false);
  const resizeRafRef = useRef<number | null>(null);
  const ptyResizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const windowMouseUpCleanupRef = useRef<(() => void) | null>(null);
  const lastPtyResizeAtRef = useRef(0);
  const lastSentSizeRef = useRef<{ widthPx: number; heightPx: number }>({
    widthPx: 0,
    heightPx: 0,
  });

  const [cursorStyle, setCursorStyle] = useState<"text" | "pointer" | "default">("text");
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [a11yLines, setA11yLines] = useState<string[]>([]);

  const { barProps: findBarProps, setMatches: setFindMatches } = usePanelFind(rootRef, {
    find: (query, direction, newQuery) => {
      if (newQuery) {
        terminalWorkerClient.search(terminalId, query);
      } else {
        terminalWorkerClient.searchNavigate(terminalId, direction === "next" ? "next" : "prev");
      }
    },
    clear: () => terminalWorkerClient.searchClear(terminalId),
    close: () => {
      terminalWorkerClient.searchClear(terminalId);
      textareaRef.current?.focus();
    },
  });

  usePanelFocusHandler(
    panelApi,
    useCallback(() => {
      textareaRef.current?.focus({ preventScroll: true });
    }, []),
  );

  // Sync file index for bare filename link matching in the worker
  const { data: fileIndexData } = useFileIndexQuery(panelWorktree);
  useEffect(() => {
    if (panelWorktreePath && fileIndexData?.files) {
      terminalWorkerClient.setFileIndex(panelWorktreePath, fileIndexData.files);
    }
  }, [panelWorktreePath, fileIndexData]);

  // Keep worker theme, font, and bidi in sync
  useEffect(() => {
    terminalWorkerClient.setTheme(gpuTheme);
  }, [gpuTheme]);

  useEffect(() => {
    const syncFontAndDpr = () => {
      terminalWorkerClient.setFont(fontConfigFromResolved(font, window.devicePixelRatio || 1));
    };
    syncFontAndDpr();

    let mq: MediaQueryList | null = null;
    const watchDpr = () => {
      mq?.removeEventListener("change", onDprChange);
      if (typeof window.matchMedia !== "function") return;
      mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      mq.addEventListener("change", onDprChange);
    };
    const onDprChange = () => {
      syncFontAndDpr();
      const curDpr = window.devicePixelRatio || 1;
      if (canvasElRef.current) {
        canvasElRef.current.style.transform = `scale(${1 / curDpr})`;
      }
      const hostEl = canvasHostRef.current;
      if (hostEl && isOnScreen(panelApi)) {
        const rect = hostEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const widthPx = Math.round(rect.width * curDpr);
          const heightPx = Math.round(rect.height * curDpr);
          lastSentSizeRef.current = { widthPx, heightPx };
          lastPtyResizeAtRef.current = performance.now();
          terminalWorkerClient.resizeTerminal(terminalId, widthPx, heightPx, true);
        }
      }
      watchDpr();
    };
    watchDpr();
    return () => {
      mq?.removeEventListener("change", onDprChange);
    };
  }, [font, panelApi, terminalId]);

  useEffect(() => {
    terminalWorkerClient.setBidi(bidiText);
  }, [bidiText]);

  const spawnCwd = panelWorktreePath ? (cwd ?? panelWorktreePath) : cwd;

  // Mount canvas, transfer OffscreenCanvas to render worker, wire lifecycle & ResizeObserver
  useEffect(() => {
    const hostEl = canvasHostRef.current;
    if (!hostEl) return;

    const dpr = window.devicePixelRatio || 1;
    terminalWorkerClient.ensureStarted({
      theme: gpuTheme,
      font: fontConfigFromResolved(font, dpr),
      bidiText,
      forceWebGL2,
    });

    exitedRef.current = false;
    setStatusBanner(null);

    const createTransferredCanvas = (): {
      canvas: OffscreenCanvas;
      widthPx: number;
      heightPx: number;
    } | null => {
      hostEl.replaceChildren();
      const rect = hostEl.getBoundingClientRect();
      const curDpr = window.devicePixelRatio || 1;
      const widthPx = rect.width > 0 ? Math.round(rect.width * curDpr) : 0;
      const heightPx = rect.height > 0 ? Math.round(rect.height * curDpr) : 0;
      const canvasEl = document.createElement("canvas");
      // Never style with width:100%/height:100% — that stretches the old bitmap whenever the panel
      // resizes before the worker commits the new size. Leaving CSS width/height as `auto` with
      // `scale(1 / dpr)` anchors the canvas at exact 1:1 physical pixels: Chromium atomically
      // updates its layout size on the exact compositor frame the worker resizes the OffscreenCanvas,
      // while the overflow-hidden container clips on shrink and shows background filler on grow.
      canvasEl.width = Math.max(1, widthPx);
      canvasEl.height = Math.max(1, heightPx);
      canvasEl.style.position = "absolute";
      canvasEl.style.top = "0";
      canvasEl.style.left = "0";
      canvasEl.style.display = "block";
      canvasEl.style.transformOrigin = "0 0";
      canvasEl.style.transform = `scale(${1 / curDpr})`;
      canvasEl.setAttribute("aria-hidden", "true");
      hostEl.appendChild(canvasEl);
      canvasElRef.current = canvasEl;
      lastSentSizeRef.current = { widthPx, heightPx };
      if (typeof canvasEl.transferControlToOffscreen !== "function") return null;
      const offscreen = canvasEl.transferControlToOffscreen();
      return { canvas: offscreen, widthPx, heightPx };
    };

    const initial = createTransferredCanvas();
    const shown = isOnScreen(panelApi);
    const initialTier = !shown ? "long_hidden" : focusedRef.current ? "focused" : "visible";

    terminalWorkerClient.registerTerminal(
      {
        id: terminalId,
        canvas: initial?.canvas,
        widthPx: initial?.widthPx ?? 0,
        heightPx: initial?.heightPx ?? 0,
        cwd: spawnCwd,
        worktreePath: panelWorktreePath ?? undefined,
        scrollbackLines,
        activatePythonEnv: useSettingsStore.getState().terminal.activatePythonEnv,
        windowId: WINDOW_ID,
        tier: initialTier,
        focused: focusedRef.current,
      },
      {
        onModes: (modes) => {
          modesRef.current = modes;
        },
        onExit: (reason, exitCode, outputLost) => {
          exitedRef.current = true;
          const end =
            reason === "host_lost"
              ? ({ reason: "host_lost" } as const)
              : ({
                  reason: "exited",
                  exitCode: exitCode ?? null,
                  outputLost: !!outputLost,
                } as const);
          setStatusBanner(terminalEndMessage(end));
        },
        onNotice: (notice, message) => {
          const payload =
            notice === "attach_failed"
              ? ({ notice: "attach_failed", message: message ?? "Unknown error" } as const)
              : ({ notice: "host_unresponsive" } as const);
          setStatusBanner(terminalNoticeMessage(payload));
        },
        onA11y: (lines) => {
          setA11yLines(lines);
        },
        onSearchResult: (active, total) => {
          setFindMatches({ active, total });
        },
        onCursorShape: (cursor) => {
          setCursorStyle(cursor);
        },
        onLinkActivate: ({ kind, target, line, col, metaKey }) => {
          if (kind === "url") {
            openUrl(target, metaKey);
            return;
          }
          const resolved =
            target.startsWith("/") || target.startsWith("~/")
              ? target
              : spawnCwd
                ? resolveRelativePath(spawnCwd, target)
                : target;
          void openPath(
            serverRef.current,
            resolved,
            line !== undefined ? { line, column: col ?? 1 } : undefined,
          );
        },
        onWorkerRestart: () => createTransferredCanvas(),
      },
    );

    notifyPanelReady(panelApi.id);

    const syncSize = (immediatePty: boolean) => {
      if (!isOnScreen(panelApi)) return;
      const rect = hostEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const curDpr = window.devicePixelRatio || 1;
      if (canvasElRef.current) {
        canvasElRef.current.style.transform = `scale(${1 / curDpr})`;
      }
      const widthPx = Math.round(rect.width * curDpr);
      const heightPx = Math.round(rect.height * curDpr);
      const sizeChanged =
        widthPx !== lastSentSizeRef.current.widthPx ||
        heightPx !== lastSentSizeRef.current.heightPx;
      if (!sizeChanged && !immediatePty) return;

      lastSentSizeRef.current = { widthPx, heightPx };
      const now = performance.now();
      const shouldClaimNow =
        immediatePty || now - lastPtyResizeAtRef.current >= PTY_RESIZE_THROTTLE_MS;

      if (shouldClaimNow) {
        if (ptyResizeTimerRef.current) {
          clearTimeout(ptyResizeTimerRef.current);
          ptyResizeTimerRef.current = null;
        }
        lastPtyResizeAtRef.current = now;
        terminalWorkerClient.resizeTerminal(terminalId, widthPx, heightPx, true);
      } else {
        // Update GPU surface immediately (1:1 text proportions + clean clip/filler) and schedule
        // a trailing PTY resize so the final (cols, rows) always reaches the host after drag stops.
        terminalWorkerClient.resizeTerminal(terminalId, widthPx, heightPx, false);
        if (ptyResizeTimerRef.current) clearTimeout(ptyResizeTimerRef.current);
        ptyResizeTimerRef.current = setTimeout(() => {
          ptyResizeTimerRef.current = null;
          if (!isOnScreen(panelApi)) return;
          const finalRect = hostEl.getBoundingClientRect();
          if (finalRect.width <= 0 || finalRect.height <= 0) return;
          const finalDpr = window.devicePixelRatio || 1;
          const finalW = Math.round(finalRect.width * finalDpr);
          const finalH = Math.round(finalRect.height * finalDpr);
          lastSentSizeRef.current = { widthPx: finalW, heightPx: finalH };
          lastPtyResizeAtRef.current = performance.now();
          terminalWorkerClient.resizeTerminal(terminalId, finalW, finalH, true);
        }, PTY_RESIZE_THROTTLE_MS);
      }
    };

    const scheduleResize = () => {
      if (resizeRafRef.current !== null) return;
      resizeRafRef.current = requestAnimationFrame(() => {
        resizeRafRef.current = null;
        syncSize(false);
      });
    };

    const updateTier = (forceVisible = false) => {
      const visible = forceVisible || isOnScreen(panelApi);
      const tier = !visible ? "long_hidden" : focusedRef.current ? "focused" : "visible";
      terminalWorkerClient.setTier(terminalId, tier, focusedRef.current);
      // Panels moved between groups or resized while hidden need an immediate size sync on show.
      if (visible) syncSize(true);
    };

    const visDisposable = panelApi.onDidVisibilityChange(() => {
      updateTier();
    });
    const activeDisposable = panelApi.onDidActiveChange((ev) => {
      if (ev.isActive && panelApi.group.api.isVisible) updateTier(true);
    });
    const dimDisposable = panelApi.onDidDimensionsChange?.(() => {
      scheduleResize();
    });
    const groupDisposable = panelApi.onDidGroupChange?.(() => {
      if (isOnScreen(panelApi)) syncSize(true);
    });

    const ro = new ResizeObserver(scheduleResize);
    ro.observe(hostEl);

    return () => {
      if (resizeRafRef.current !== null) {
        cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
      if (ptyResizeTimerRef.current) {
        clearTimeout(ptyResizeTimerRef.current);
        ptyResizeTimerRef.current = null;
      }
      windowMouseUpCleanupRef.current?.();
      windowMouseUpCleanupRef.current = null;
      ro.disconnect();
      visDisposable.dispose();
      activeDisposable.dispose();
      dimDisposable?.dispose();
      groupDisposable?.dispose();
      canvasElRef.current = null;
      terminalWorkerClient.unregisterTerminal(terminalId, false);
    };
  }, [terminalId, panelApi]);

  // Keyboard & IME input on hidden textarea
  const handleKeyDown = useCallback(
    (ev: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (exitedRef.current) return;
      if (composingRef.current) return;
      const decision = translateTerminalKeyEvent(ev.nativeEvent, modesRef.current, true);
      if (decision.action === "passthrough") return;
      if (decision.action === "ignore") return;
      ev.preventDefault();
      ev.stopPropagation();

      if (decision.action === "send") {
        terminalWorkerClient.sendInput(
          terminalId,
          decision.data,
          decision.predictiveChar,
          performance.timeOrigin + performance.now(),
        );
      } else if (decision.action === "scroll") {
        terminalWorkerClient.scrollTo(terminalId, decision.target);
      } else if (decision.action === "clear") {
        terminalWorkerClient.clearTerminal(terminalId);
      } else if (decision.action === "copy") {
        void terminalWorkerClient.copySelection(terminalId).then((text) => {
          if (text) copyToClipboard(text, "terminal selection");
        });
      }
    },
    [terminalId],
  );

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const handleCompositionUpdate = useCallback(
    (ev: React.CompositionEvent<HTMLTextAreaElement>) => {
      terminalWorkerClient.setImePreedit(terminalId, ev.data ?? "");
    },
    [terminalId],
  );

  const handleCompositionEnd = useCallback(
    (ev: React.CompositionEvent<HTMLTextAreaElement>) => {
      composingRef.current = false;
      terminalWorkerClient.setImePreedit(terminalId, "");
      const text = ev.data;
      if (textareaRef.current) textareaRef.current.value = "";
      if (text && !exitedRef.current) {
        terminalWorkerClient.sendInput(
          terminalId,
          text,
          undefined,
          performance.timeOrigin + performance.now(),
        );
      }
    },
    [terminalId],
  );

  const handleInput = useCallback(
    (ev: React.FormEvent<HTMLTextAreaElement>) => {
      // Captures dead-key completions & mobile/OS text insertion not sent through keydown
      if (composingRef.current) return;
      const ta = ev.currentTarget;
      const value = ta.value;
      ta.value = "";
      if (value && !exitedRef.current) {
        terminalWorkerClient.sendInput(
          terminalId,
          value,
          undefined,
          performance.timeOrigin + performance.now(),
        );
      }
    },
    [terminalId],
  );

  const handlePaste = useCallback(
    (ev: React.ClipboardEvent<HTMLTextAreaElement>) => {
      if (exitedRef.current) return;
      const text = ev.clipboardData.getData("text/plain");
      if (!text) return;
      ev.preventDefault();
      const bracketed = (modesRef.current & MODE_BRACKETED_PASTE) !== 0;
      const payload = bracketed ? `\x1b[200~${text}\x1b[201~` : text;
      terminalWorkerClient.sendInput(terminalId, payload);
    },
    [terminalId],
  );

  const handleCopy = useCallback(
    (ev: React.ClipboardEvent<HTMLTextAreaElement>) => {
      ev.preventDefault();
      void terminalWorkerClient.copySelection(terminalId).then((text) => {
        if (text) copyToClipboard(text, "terminal selection");
      });
    },
    [terminalId],
  );

  const handleFocus = useCallback(() => {
    focusedRef.current = true;
    if (isOnScreen(panelApi)) {
      terminalWorkerClient.setTier(terminalId, "focused", true);
    }
    if ((modesRef.current & MODE_FOCUS_REPORTING) !== 0 && !exitedRef.current) {
      terminalWorkerClient.sendInput(terminalId, "\x1b[I");
    }
  }, [terminalId, panelApi]);

  const handleBlur = useCallback(() => {
    focusedRef.current = false;
    if (isOnScreen(panelApi)) {
      terminalWorkerClient.setTier(terminalId, "visible", false);
    }
    if ((modesRef.current & MODE_FOCUS_REPORTING) !== 0 && !exitedRef.current) {
      terminalWorkerClient.sendInput(terminalId, "\x1b[O");
    }
  }, [terminalId, panelApi]);

  const sendPointer = useCallback(
    (
      kind: "down" | "move" | "up" | "dblclick" | "tripleclick" | "wheel",
      ev: React.MouseEvent | React.WheelEvent,
    ) => {
      const hostEl = canvasHostRef.current;
      if (!hostEl) return;
      const rect = hostEl.getBoundingClientRect();
      terminalWorkerClient.sendPointer({
        type: "pointer",
        id: terminalId,
        kind,
        xCss: ev.clientX - rect.left,
        yCss: ev.clientY - rect.top,
        button: ev.button,
        buttons: ev.buttons,
        shiftKey: ev.shiftKey,
        altKey: ev.altKey,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
        deltaY: "deltaY" in ev ? ev.deltaY : 0,
      });
    },
    [terminalId],
  );

  const handleMouseDown = useCallback(
    (ev: React.MouseEvent) => {
      // Prevent browser default mousedown focus shift from immediately blurring the hidden textarea
      if (ev.button === 0) ev.preventDefault();
      textareaRef.current?.focus({ preventScroll: true });
      if (ev.detail === 3) {
        sendPointer("tripleclick", ev);
      } else {
        sendPointer("down", ev);
        if (ev.button === 0) {
          windowMouseUpCleanupRef.current?.();
          const onWindowMouseUp = (upEv: MouseEvent) => {
            windowMouseUpCleanupRef.current?.();
            windowMouseUpCleanupRef.current = null;
            const hostEl = canvasHostRef.current;
            if (!hostEl) return;
            const rect = hostEl.getBoundingClientRect();
            terminalWorkerClient.sendPointer({
              type: "pointer",
              id: terminalId,
              kind: "up",
              xCss: upEv.clientX - rect.left,
              yCss: upEv.clientY - rect.top,
              button: upEv.button,
              buttons: upEv.buttons,
              shiftKey: upEv.shiftKey,
              altKey: upEv.altKey,
              ctrlKey: upEv.ctrlKey,
              metaKey: upEv.metaKey,
              deltaY: 0,
            });
          };
          window.addEventListener("mouseup", onWindowMouseUp);
          windowMouseUpCleanupRef.current = () => {
            window.removeEventListener("mouseup", onWindowMouseUp);
          };
        }
      }
    },
    [sendPointer, terminalId],
  );

  return (
    <div
      ref={rootRef}
      data-terminal-id={terminalId}
      data-terminal-renderer="gpu"
      className="relative h-full w-full overflow-hidden"
    >
      <div
        className="h-full w-full overflow-hidden p-3"
        style={{ backgroundColor: backgroundCss, cursor: cursorStyle }}
        onMouseDown={handleMouseDown}
        onMouseMove={(ev) => sendPointer("move", ev)}
        onMouseUp={(ev) => sendPointer("up", ev)}
        onDoubleClick={(ev) => sendPointer("dblclick", ev)}
        onWheel={(ev) => sendPointer("wheel", ev)}
      >
        <div ref={canvasHostRef} className="relative h-full w-full overflow-hidden" />
        {/* Hidden textarea owns native keyboard, dead keys, IME composition, and clipboard */}
        <textarea
          ref={textareaRef}
          aria-label="Terminal input"
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="pointer-events-none fixed -top-[9999px] left-0 h-4 w-4 opacity-0"
          onKeyDown={handleKeyDown}
          onCompositionStart={handleCompositionStart}
          onCompositionUpdate={handleCompositionUpdate}
          onCompositionEnd={handleCompositionEnd}
          onInput={handleInput}
          onPaste={handlePaste}
          onCopy={handleCopy}
          onFocus={handleFocus}
          onBlur={handleBlur}
        />
        {/* Screen-reader DOM text mirror of the focused screen (C8) */}
        <div
          role="region"
          aria-label="Terminal screen"
          aria-live="polite"
          data-testid="terminal-a11y-mirror"
          className="sr-only whitespace-pre"
        >
          {a11yLines.join("\n")}
        </div>
      </div>
      {statusBanner && (
        <div className="pointer-events-none absolute right-3 bottom-3 left-3 rounded bg-black/70 px-3 py-1.5 font-mono text-xs text-neutral-300">
          [{statusBanner}]
        </div>
      )}
      {findBarProps && <FindBar label="Find in terminal" {...findBarProps} />}
      <FrozenTerminalBanner terminalId={terminalId} />
    </div>
  );
}
