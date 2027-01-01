/**
 * Typed message protocol between the main thread (`worker-client.ts`) and the per-window
 * `render-worker.ts`.
 *
 * Notice that screen snapshots, deltas, and scrollback pages NEVER cross this channel — they flow
 * directly between the Loxel server and the render worker over `/ws/terminal-screen`, keeping main
 * thread cost <= 1 ms/frame even at 64 visible busy TUIs (B4, B5).
 */
import type { SubscriptionTier } from "@/api/terminal-screen-protocol";

import type { GpuTerminalTheme } from "./color-contrast";
import type { AtlasFontConfig } from "./glyph-atlas";

export interface BundledFontFaceSpec {
  family: string;
  url: string;
  weight: string;
  style: string;
}

export interface GpuWorkerStats {
  backend: "webgpu" | "webgl2" | "none";
  gpuDevices: number;
  fallbacks: number;
  atlasBytes: number;
  atlasGlyphCount: number;
  workerFrameSamplesMs: number[];
  perTerminalFps: Record<
    string,
    { fps: number; drops: number; frames: number; lastFrameAt: number }
  >;
  firstFrameAt: Record<string, number>;
  firstCorrectFrameAt: Record<string, number>;
  keyGlyphDeltaMs: number[];
  activeTerminalCount: number;
  longHiddenHandleCount: number;
  wsBytesReceived: number;
  hiddenBytesReceived: number;
  reconnectCount: number;
}

export type MainToWorkerMessage =
  | {
      type: "init";
      wsUrl: string;
      font: AtlasFontConfig;
      theme: GpuTerminalTheme;
      bidiText: boolean;
      forceWebGL2: boolean;
      bundledFonts: BundledFontFaceSpec[];
    }
  | { type: "set_ws_url"; wsUrl: string }
  | { type: "set_theme"; theme: GpuTerminalTheme }
  | { type: "set_font"; font: AtlasFontConfig }
  | { type: "set_bidi"; enabled: boolean }
  | {
      type: "register_terminal";
      id: string;
      canvas?: OffscreenCanvas;
      widthPx: number;
      heightPx: number;
      cwd?: string;
      worktreePath?: string;
      scrollbackLines?: number;
      activatePythonEnv?: boolean;
      windowId?: string;
      tier: SubscriptionTier;
      maxFps?: number;
      focused: boolean;
    }
  | {
      type: "attach_canvas";
      id: string;
      canvas: OffscreenCanvas;
      widthPx: number;
      heightPx: number;
    }
  | { type: "unregister_terminal"; id: string; destroy: boolean }
  | { type: "set_tier"; id: string; tier: SubscriptionTier; maxFps?: number; focused: boolean }
  | { type: "resize_terminal"; id: string; widthPx: number; heightPx: number; claim: boolean }
  | { type: "send_input"; id: string; data: string; predictiveChar?: string; sentAtMs?: number }
  | {
      type: "pointer";
      id: string;
      kind: "down" | "move" | "up" | "dblclick" | "tripleclick" | "wheel";
      xCss: number;
      yCss: number;
      button: number;
      buttons: number;
      shiftKey: boolean;
      altKey: boolean;
      ctrlKey: boolean;
      metaKey: boolean;
      deltaY: number;
    }
  | { type: "set_ime_preedit"; id: string; text: string }
  | { type: "scroll_to"; id: string; target: "top" | "bottom" | number }
  | { type: "clear_terminal"; id: string }
  | { type: "copy_selection"; id: string; requestId: number }
  | {
      type: "search";
      id: string;
      requestId: number;
      query: string;
      caseSensitive?: boolean;
      regex?: boolean;
      wholeWord?: boolean;
    }
  | { type: "search_navigate"; id: string; direction: "next" | "prev" }
  | { type: "search_clear"; id: string }
  | { type: "set_file_index"; worktreePath: string; files: string[] }
  | { type: "simulate_device_loss" }
  | { type: "bench_get_stats"; requestId: number }
  | { type: "bench_reset_stats" }
  | { type: "bench_watch_sentinel"; id: string; sentinel: string }
  | { type: "bench_register_hidden_handles"; count: number }
  | { type: "bench_clear_hidden_handles" };

export type WorkerToMainMessage =
  | { type: "ready"; backend: "webgpu" | "webgl2"; cellWidthCss: number; cellHeightCss: number }
  | { type: "metrics_changed"; cellWidthCss: number; cellHeightCss: number }
  | { type: "terminal_size"; id: string; cols: number; rows: number }
  | { type: "terminal_title"; id: string; title: string }
  | {
      type: "terminal_exit";
      id: string;
      reason: "exited" | "host_lost";
      exitCode?: number | null;
      outputLost?: boolean;
    }
  | {
      type: "terminal_notice";
      id: string;
      notice: "attach_failed" | "host_unresponsive";
      message?: string;
    }
  | { type: "terminal_modes"; id: string; modes: number }
  | { type: "a11y_snapshot"; id: string; lines: string[]; cursorX: number; cursorY: number }
  | { type: "copy_result"; requestId: number; text: string }
  | { type: "search_result"; id: string; requestId: number; active: number; total: number }
  | {
      type: "link_activate";
      id: string;
      kind: "url" | "file";
      target: string;
      line?: number;
      col?: number;
      metaKey: boolean;
    }
  | { type: "cursor_shape"; id: string; cursor: "text" | "pointer" | "default" }
  | { type: "device_recovered"; backend: "webgpu" | "webgl2" }
  | { type: "surfaces_need_recreate"; backend: "webgpu" | "webgl2" }
  | { type: "bench_stats"; requestId: number; stats: GpuWorkerStats }
  | { type: "error"; message: string };
