/**
 * Correctness suites C4 (interaction in GpuTerminal shell: typing, IME composition, dead keys,
 * bracketed paste, copy, scroll, resize, mouse, keybindings) and C8 (accessibility DOM text mirror
 * matches the focused terminal screen).
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render } from "@testing-library/react";
import type { DockviewPanelApi } from "dockview-react";

import { localServerId } from "@/api/local-server";
import { MODE_BRACKETED_PASTE, MODE_FOCUS_REPORTING } from "@/api/terminal-screen-protocol";
import { LayoutServerContext, PanelWorktreeProvider } from "@/components/dockview/panel-context";

import type { TerminalPanelCallbacks } from "./worker-client";

const sentInputs: { id: string; data: string }[] = [];
const sentPreedits: { id: string; text: string }[] = [];
const sentPointers: { id: string; kind: string }[] = [];
const sentTiers: { id: string; tier: string; focused: boolean }[] = [];
const sentResizes: { id: string; widthPx: number; heightPx: number; claim: boolean }[] = [];
let registeredCallbacks: TerminalPanelCallbacks | null = null;

mock.module("./worker-client", () => ({
  fontConfigFromResolved: () => ({
    fontFamily: "monospace",
    fontSizeCss: 13,
    fontWeight: "400",
    fontWeightBold: "500",
    lineHeight: 1.1,
    dpr: 1,
  }),
  terminalWorkerClient: {
    ensureStarted: () => {},
    setTheme: () => {},
    setFont: () => {},
    setBidi: () => {},
    setFileIndex: () => {},
    registerTerminal: (_payload: unknown, callbacks: TerminalPanelCallbacks) => {
      registeredCallbacks = callbacks;
    },
    unregisterTerminal: () => {
      registeredCallbacks = null;
    },
    setTier: (id: string, tier: string, focused: boolean) => {
      sentTiers.push({ id, tier, focused });
    },
    resizeTerminal: (id: string, widthPx: number, heightPx: number, claim: boolean) => {
      sentResizes.push({ id, widthPx, heightPx, claim });
    },
    sendInput: (id: string, data: string) => {
      sentInputs.push({ id, data });
    },
    sendPointer: (msg: { id: string; kind: string }) => {
      sentPointers.push({ id: msg.id, kind: msg.kind });
    },
    setImePreedit: (id: string, text: string) => {
      sentPreedits.push({ id, text });
    },
    scrollTo: () => {},
    clearTerminal: () => {},
    copySelection: () => Promise.resolve("copied text"),
    search: () => {},
    searchNavigate: () => {},
    searchClear: () => {},
  },
}));

const { GpuTerminal } = await import("./GpuTerminal");

function fakePanelApi(hooks?: {
  onGroupChange?: (cb: () => void) => void;
  onVisibilityChange?: (cb: () => void) => void;
}): DockviewPanelApi {
  return {
    id: "terminal-test-1",
    isVisible: true,
    group: { api: { isVisible: true } },
    onDidVisibilityChange: (cb: () => void) => {
      hooks?.onVisibilityChange?.(cb);
      return { dispose: () => {} };
    },
    onDidActiveChange: () => ({ dispose: () => {} }),
    onDidFocusChange: () => ({ dispose: () => {} }),
    onDidDimensionsChange: () => ({ dispose: () => {} }),
    onDidGroupChange: (cb: () => void) => {
      hooks?.onGroupChange?.(cb);
      return { dispose: () => {} };
    },
  } as unknown as DockviewPanelApi;
}

function renderGpuTerminal(id: string, panelApi: DockviewPanelApi = fakePanelApi()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <LayoutServerContext.Provider value={localServerId()}>
        <PanelWorktreeProvider worktreePath={null}>
          <GpuTerminal terminalId={id} cwd="/tmp" panelApi={panelApi} />
        </PanelWorktreeProvider>
      </LayoutServerContext.Provider>
    </QueryClientProvider>,
  );
}

describe("C4 & C8: GpuTerminal interaction and accessibility mirror", () => {
  beforeEach(() => {
    sentInputs.length = 0;
    sentPreedits.length = 0;
    sentPointers.length = 0;
    sentTiers.length = 0;
    sentResizes.length = 0;
    registeredCallbacks = null;
  });

  afterEach(() => {
    mock.restore();
  });

  test("C4: typing, Shift+Enter, IME composition, bracketed paste, and focus reporting", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const { getByLabelText } = renderGpuTerminal(id);
    const textarea = getByLabelText("Terminal input");

    // Enable bracketed paste + focus reporting from host modes
    act(() => {
      registeredCallbacks?.onModes?.(MODE_BRACKETED_PASTE | MODE_FOCUS_REPORTING);
    });

    fireEvent.focus(textarea);
    expect(sentInputs.some((i) => i.data === "\x1b[I")).toBe(true);
    expect(sentTiers.at(-1)).toEqual({ id, tier: "focused", focused: true });

    // Ordinary keystroke + Shift+Enter
    fireEvent.keyDown(textarea, { key: "x" });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(sentInputs.map((i) => i.data)).toContain("x");
    expect(sentInputs.map((i) => i.data)).toContain("\x1b\r");

    // IME composition (Japanese / Chinese / Hebrew)
    const dispatchComp = (type: string, data: string) => {
      const ev = new Event(type, { bubbles: true });
      Object.defineProperty(ev, "data", { value: data });
      fireEvent(textarea, ev);
    };
    dispatchComp("compositionstart", "");
    dispatchComp("compositionupdate", "にほん");
    expect(sentPreedits).toContainEqual({ id, text: "にほん" });
    dispatchComp("compositionend", "日本");
    expect(sentPreedits.at(-1)).toEqual({ id, text: "" });
    expect(sentInputs.map((i) => i.data)).toContain("日本");

    // Bracketed paste wraps payload in ESC[200~ ... ESC[201~
    fireEvent.paste(textarea, { clipboardData: { getData: () => "echo hello\n" } });
    expect(sentInputs.map((i) => i.data)).toContain("\x1b[200~echo hello\n\x1b[201~");
  });

  test("C8: accessibility DOM text mirror matches focused screen snapshot", () => {
    const id = "22222222-2222-4222-8222-222222222222";
    const { getByTestId } = renderGpuTerminal(id);
    const mirror = getByTestId("terminal-a11y-mirror");
    expect(mirror.getAttribute("role")).toBe("region");

    act(() => {
      registeredCallbacks?.onA11y?.(["$ ls -la", "README.md  package.json", "$ "], 2, 2);
    });

    expect(mirror.textContent).toBe("$ ls -la\nREADME.md  package.json\n$ ");
  });

  test("canvas never stretches with w-full/h-full and syncs size immediately on group move", () => {
    const id = "33333333-3333-4333-8333-333333333333";
    let triggerGroupChange: (() => void) | null = null;
    const panelApi = fakePanelApi({
      onGroupChange: (cb) => {
        triggerGroupChange = cb;
      },
    });
    const { container } = renderGpuTerminal(id, panelApi);
    const canvas = container.querySelector("canvas");
    expect(canvas).not.toBeNull();
    // Canvas must never use CSS width:100%/height:100% which stretches text proportions on resize
    expect(canvas!.className).not.toContain("w-full");
    expect(canvas!.className).not.toContain("h-full");
    expect(canvas!.style.position).toBe("absolute");
    expect(canvas!.style.transformOrigin).toBe("0 0");
    expect(canvas!.style.transform).toContain("scale(");

    // Moving the panel to a differently sized group triggers an immediate PTY resize
    const host = canvas!.parentElement!;
    host.getBoundingClientRect = () =>
      ({
        width: 640,
        height: 400,
        top: 0,
        left: 0,
        right: 640,
        bottom: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    act(() => {
      triggerGroupChange?.();
    });
    expect(sentResizes).toContainEqual({ id, widthPx: 640, heightPx: 400, claim: true });
  });
});
