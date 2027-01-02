/**
 * A terminal panel drawn from streamed screens: the terminal host parses the output, and the
 * window's render worker draws it (src/terminal-renderer/). The panel only places the canvas and
 * takes the user's input. See docs/TERMINAL_SCREENS.md.
 */
import type { DockviewPanelApi } from "dockview-react";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { wsClientOf } from "@/api/client";
import { SCREENS_SOCKET_PATH } from "@/api/screen-protocol";
import { connectionOf } from "@/api/server-connection";
import { clampTerminalSize } from "@/api/terminal-limits";
import { usePanelServer, usePanelWorktree } from "@/components/dockview/panel-context";
import { FindBar } from "@/components/ui/find-bar";
import { usePanelFind } from "@/hooks/usePanelFind";
import { usePanelFocusHandler } from "@/hooks/usePanelFocusHandler";
import { frontendLog } from "@/lib/frontend-logger";
import { notifyPanelReady } from "@/lib/panel-focus";
import { WINDOW_ID } from "@/lib/window-id";
import { useFileIndexQuery } from "@/queries/use-file-index";
import { useSettingsStore } from "@/store/settings-store";
import {
  CANVAS_STEP,
  type RendererView,
  type SizedCanvas,
  terminalRenderer,
  type ViewCommand,
  type ViewMessage,
} from "@/terminal-renderer/renderer-client";
import type { CanvasSize, ViewState } from "@/terminal-renderer/renderer-messages";
import { updateMirror } from "@/terminal-renderer/screen-mirror";
import {
  type CellMetrics,
  measureCell,
  type TerminalLook,
} from "@/terminal-renderer/terminal-look";
import type { TerminalColors } from "@/terminal-screen/palette";

import { buildFileIndex, type TerminalPaths } from "./file-link-provider";
import { FrozenTerminalBanner } from "./FrozenTerminalBanner";
import { terminalEndMessage, terminalNoticeMessage } from "./terminal-end-message";
import { TerminalInput } from "./terminal-input";
import { type FoundLink, findLinkAt, openTerminalLink } from "./terminal-links";
import { CLAIM_EVENTS, isOnScreen, loadTerminalFont, MODIFIER_KEYS } from "./terminal-panel";
import { useTerminalLook } from "./terminal-panel-look";

const log = frontendLog.child("terminal");

/** Kept free at the right edge for the scrollbar, as wide as xterm.js's. */
const SCROLLBAR_SPACE = 14;
/** Around the terminal, on every side (the `p-3` below). */
const PADDING = 12;
/**
 * How much smaller a terminal is than its panel says: by the padding, and by what the cards keep
 * around them. Corrected by what any terminal measures once it is laid out.
 */
const panelFrame = { width: PADDING * 2 + 10, height: PADDING * 2 + 5 };
/** How long an answer that may be to the panel's last terminal leaves the screens to come. */
const ANSWER_GRACE_MS = 2000;
/** How long a panel keeps its size before that counts: layout changes are animated. */
const SETTLED_MS = 200;
/** How long a panel that became smaller keeps its canvas: the browser lays out the page for another. */
const TOO_LARGE_MS = 3000;
/** The size of a terminal whose panel has none yet, as xterm.js's. */
const UNKNOWN_SIZE = { cols: 80, rows: 24 };
/** How often a panel being resized gives the program its new size. */
const RESIZE_INTERVAL_MS = 50;

interface ScreenTerminalProps {
  terminalId: string;
  /** Directory the shell starts in when it is not the panel's worktree. */
  cwd?: string;
  panelApi: DockviewPanelApi;
  /** The terminal cannot be shown this way: its host streams no screens, or the window has no GPU. */
  onUnavailable: () => void;
}

/** The room for a terminal, in CSS pixels. */
interface Room {
  width: number;
  height: number;
}

/** A terminal panel's connection to its session and to the renderer, for as long as it is mounted. */
class TerminalLink {
  view: RendererView | null = null;
  canvas: HTMLCanvasElement | null = null;
  isShown = false;
  state: ViewState | null = null;
  metrics: CellMetrics | null = null;
  /** The size the program has, or is about to be given. */
  size: { cols: number; rows: number } | null = null;
  /** The room there is for the terminal right now, in CSS pixels, while its panel is laid out. */
  room: Room | null = null;
  /** The cells it is shown at, which follow every step of a layout change; undefined at first. */
  shownSize: { cols: number; rows: number } | null | undefined = undefined;
  isAttached = false;
  hasExited = false;
  /**
   * Whether this view is the terminal's active one, as far as it knows: it is once it attaches or
   * claims the terminal, and stops being when another window does.
   */
  isActive = false;
  /** The panel's elements, while it has any. */
  body: TerminalBody | null = null;

  /** The size of `canvas`, and the display's pixels it is for. */
  canvasSize: CanvasSize = { width: 0, height: 0 };
  devicePixelRatio = 0;

  readonly command = (sent: ViewCommand): void => this.view?.send(sent);

  /** Put a canvas in the panel, under the one it has until that goes. */
  readonly place = ({ element, size }: SizedCanvas, devicePixelRatio: number): void => {
    fitCanvas(element, size, devicePixelRatio);
    this.body?.container.prepend(element);
    this.canvas = element;
    this.canvasSize = size;
    this.devicePixelRatio = devicePixelRatio;
  };
}

/** What a panel on screen does with what the renderer says. */
interface TerminalBody {
  container: HTMLElement;
  onMessage(message: ViewMessage): void;
}

/**
 * The panel stays attached to its session and, once it was hidden for a while, is nothing more: its
 * elements ({@link TerminalScreen}) come and go with its canvas, so that hundreds of background tabs
 * cost next to nothing.
 */
export function ScreenTerminal({ terminalId, cwd, panelApi, onUnavailable }: ScreenTerminalProps) {
  const worktreePath = usePanelWorktree()?.path;
  const server = usePanelServer();
  const look = useTerminalLook();
  const [message, setMessage] = useState<string | null>(null);
  const [hasBody, setHasBody] = useState(() => isOnScreen(panelApi));
  const [link] = useState(() => new TerminalLink());

  // A Home terminal has no worktree: its shell starts in `cwd` (the home directory).
  const directory = cwd ?? worktreePath;
  const paths = useMemo<TerminalPaths | null>(
    () => (directory ? { cwd: directory, ...(worktreePath ? { worktreePath } : {}) } : null),
    [directory, worktreePath],
  );
  const latest = { look, paths, onUnavailable };
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const fitRef = useRef<() => void>(() => {});
  const showSizeRef = useRef<() => void>(() => {});

  useEffect(() => {
    const ws = wsClientOf(server);
    let isDisposed = false;
    let resizeFrame = 0;
    /** The window's size in the last frame of `resizeFrame`. */
    let windowSize = "";
    let changedAt = 0;
    let resizedAt = -Infinity;
    /** The last size the program was given. */
    let sentSize: typeof link.size = null;
    let answerTimer: ReturnType<typeof setTimeout> | null = null;
    let shrinkTimer: ReturnType<typeof setTimeout> | null = null;

    const sendResize = () => {
      if (!link.size || link.size === sentSize) return;
      sentSize = link.size;
      resizedAt = performance.now();
      ws.send({ type: "terminal_resize", id: terminalId, ...link.size });
    };
    /** The size that fills `room`; null while it is none, or the font is not here. */
    const sizeIn = (room: Room) => {
      const { metrics } = link;
      if (!metrics || room.width <= 0 || room.height <= 0) return null;
      const { devicePixelRatio } = latestRef.current.look;
      return clampTerminalSize(
        Math.floor(((room.width - SCROLLBAR_SPACE) * devicePixelRatio) / metrics.cellWidth),
        Math.floor((room.height * devicePixelRatio) / metrics.cellHeight),
      );
    };
    /**
     * Take the size of the panel, if it changed; whether it did. A background tab is not laid out,
     * but its group knows how large it will be.
     */
    const fit = (): boolean => {
      const size = sizeIn(areaIn(panelApi));
      if (!size || (size.cols === link.size?.cols && size.rows === link.size.rows)) return false;
      link.size = size;
      return true;
    };
    /** Show the terminal at the size of its panel now, whatever the program knows of it yet. */
    const showSize = () => {
      // Until it is attached, nobody else's size is known of.
      const isOwn = link.isActive || !link.isAttached;
      const size = isOwn ? sizeIn(link.room ?? areaIn(panelApi)) : null;
      // Not laid out yet, or the font is not here: it is told once it can be.
      if (isOwn && !size) return;
      const { shownSize } = link;
      if (
        shownSize !== undefined &&
        size?.cols === shownSize?.cols &&
        size?.rows === shownSize?.rows
      )
        return;
      link.shownSize = size;
      link.command({ type: "size", size });
    };
    showSizeRef.current = showSize;
    /**
     * Have a canvas as large as the terminal needs, which the panel's size says before an animation
     * gets there. One on display never changes its size, and another takes its place.
     */
    const keepCanvasFit = (isSettled = false) => {
      const { canvas, canvasSize, view } = link;
      if (!canvas || !view || !link.isShown) return;
      const { devicePixelRatio } = latestRef.current.look;
      const area = areaIn(panelApi);
      const room = {
        width: Math.max(area.width, link.room?.width ?? 0),
        height: Math.max(area.height, link.room?.height ?? 0),
      };
      const misfit = canvasMisfit(canvasSize, room, devicePixelRatio);
      if (!misfit && link.devicePixelRatio === devicePixelRatio) return;
      // One that is too large is no hurry, and is not to be replaced by another such.
      if (shrinkTimer !== null) clearTimeout(shrinkTimer);
      shrinkTimer = null;
      if (misfit === "large" && !isSettled && link.devicePixelRatio === devicePixelRatio) {
        shrinkTimer = setTimeout(() => keepCanvasFit(true), TOO_LARGE_MS);
        return;
      }
      const size = canvasSizeFor(room, devicePixelRatio);
      const other = view.changeCanvas(size, misfit === "large");
      if (other) link.place(other, devicePixelRatio);
    };

    const attach = () => {
      const { paths: target, look: current } = latestRef.current;
      if (!link.size || !target) return;
      const { scrollbackLines, activatePythonEnv } = useSettingsStore.getState().terminal;
      ws.send({
        type: "terminal_attach",
        id: terminalId,
        ...link.size,
        ...target,
        scrollbackLines,
        activatePythonEnv,
        windowId: WINDOW_ID,
        screens: replyColors(current),
      });
      log.info("Terminal attach requested", { terminalId, ...link.size, ...target });
      sentSize = link.size;
      link.isAttached = true;
      link.isActive = true;
      showSize();
    };
    /**
     * Give the program of a terminal in use here the size of its panel: at once, then at most so
     * often while it changes, and the last one once a frame brings no other.
     */
    const fitNow = () => {
      if (isDisposed) return;
      tellSize();
      // After the size is on its way, since another canvas takes the page a while.
      keepCanvasFit();
    };
    const tellSize = () => {
      if (!link.isAttached) {
        // The font is still loading.
        if (!link.metrics) return;
        // A background tab starts its shell too.
        if (!fit()) link.size ??= UNKNOWN_SIZE;
        attach();
        return;
      }
      if (!isOnScreen(panelApi) || !link.isActive) return;
      if (!fit()) return;
      if (performance.now() - resizedAt >= RESIZE_INTERVAL_MS) {
        sendResize();
        return;
      }
      changedAt = performance.now();
      if (resizeFrame !== 0) return;
      windowSize = sizeOfWindow();
      resizeFrame = requestAnimationFrame(sendLast);
    };
    /**
     * Each frame after a size that had to wait, until one brings no other. What the pointer does in
     * a frame is known by now, and so is the window's size, which the panels only follow later.
     */
    const sendLast = (frameStart: number) => {
      const window = sizeOfWindow();
      const isChanging = changedAt >= frameStart || window !== windowSize;
      windowSize = window;
      resizeFrame = isChanging ? requestAnimationFrame(sendLast) : 0;
      if (!isChanging || performance.now() - resizedAt >= RESIZE_INTERVAL_MS) sendResize();
    };
    fitRef.current = fitNow;

    const mountView = () => {
      const socketUrl = connectionOf(server).socketUrl(SCREENS_SOCKET_PATH);
      link.view = terminalRenderer.mount(
        { terminalId, socketUrl },
        {
          onMessage: (received) => {
            if (received.type === "state") link.state = received.state;
            link.body?.onMessage(received);
          },
          onWarm: () => warm(),
          onReleased: () => {
            link.canvas = null;
            setHasBody(false);
          },
          onRestart: () => {
            // Its canvas went with the worker.
            link.canvas?.remove();
            link.canvas = null;
            link.state = null;
            link.isShown = false;
            mountView();
          },
          onUnavailable: () => latestRef.current.onUnavailable(),
        },
      );
      if (!link.view) {
        latestRef.current.onUnavailable();
        return;
      }
      // After a restart of the worker the user may be typing already.
      if (link.body?.container.contains(document.activeElement)) {
        link.command({ type: "focus", isFocused: true });
      }
      link.shownSize = undefined;
      showSize();
      setShown(isOnScreen(panelApi));
    };
    /**
     * Have the terminal drawn while it is on screen, on a new canvas if it has none. The canvas
     * joins the page with the panel's elements, which may only follow.
     */
    const setShown = (isShown: boolean) => {
      if (isShown === link.isShown || !link.view) return;
      link.isShown = isShown;
      if (!isShown) {
        link.view.hide();
        // It may have another when it is shown again.
        link.room = null;
        return;
      }
      showSize();
      const { devicePixelRatio } = latestRef.current.look;
      const canvas = link.view.show(canvasSizeFor(areaIn(panelApi), devicePixelRatio));
      if (canvas.element !== link.canvas) link.place(canvas, devicePixelRatio);
      else keepCanvasFit();
      // Now, or the panel would show without its terminal for a frame or more.
      if (link.body) setHasBody(true);
      else flushSync(() => setHasBody(true));
    };
    /** Have a hidden terminal ready in its panel, which is then all there is to show. */
    const warm = () => {
      if (link.isShown || link.canvas || !link.view) return;
      const { devicePixelRatio } = latestRef.current.look;
      showSize();
      const size = canvasSizeFor(areaIn(panelApi), devicePixelRatio);
      link.place(link.view.warm(size), devicePixelRatio);
      setHasBody(true);
    };

    terminalRenderer.setLook(latestRef.current.look);
    mountView();
    void loadTerminalFont().then(() => {
      if (isDisposed) return;
      link.metrics = measure(latestRef.current.look);
      fitNow();
      showSize();
    });
    const visibility = panelApi.onDidVisibilityChange(() => {
      // Shown at once, so that its screen is on its way before the panel is laid out. Hidden where
      // the state settles: saving a layout while a group is maximized shows and re-hides the rest.
      if (isOnScreen(panelApi)) setShown(true);
      queueMicrotask(() => {
        if (!isDisposed) setShown(isOnScreen(panelApi));
      });
    });
    // Known before the page is laid out again, which the program then need not wait for. One change
    // of the layout can go through several sizes.
    let isSizeChanging = false;
    const dimensions = panelApi.onDidDimensionsChange(() => {
      if (isSizeChanging || !isOnScreen(panelApi)) return;
      isSizeChanging = true;
      queueMicrotask(() => {
        isSizeChanging = false;
        fitNow();
        if (!link.room) showSize();
      });
    });
    const unsubscribe = ws.subscribe((received) => {
      if (received.type === "terminal_state" && received.id === terminalId) {
        // The answer where the host streams no screens. A server too old to say so gives the plain
        // one, and so does any server to an xterm.js this panel had until just now.
        if (received.insteadOfScreens) latestRef.current.onUnavailable();
        else {
          answerTimer ??= setTimeout(() => {
            if (!link.state) latestRef.current.onUnavailable();
          }, ANSWER_GRACE_MS);
        }
      } else if (received.type === "terminal_size" && received.id === terminalId) {
        // Another window showing this terminal is in use: its size stands until this one is.
        link.isActive = false;
        showSize();
      } else if (received.type === "terminal_notice" && received.id === terminalId) {
        setMessage(terminalNoticeMessage(received));
        log.warn("Terminal notice", { terminalId, notice: received.notice });
      } else if (received.type === "terminal_exit" && received.id === terminalId) {
        link.hasExited = true;
        setMessage(terminalEndMessage(received));
        log.info("Terminal exited", { terminalId, reason: received.reason });
      }
    });
    const attachAgain = () => {
      if (link.hasExited || !link.isAttached) return;
      if (link.isActive && isOnScreen(panelApi)) fit();
      setMessage(null);
      attach();
    };
    const unsubReconnect = ws.onReconnect(attachAgain);
    // The host keeps as much history as the last attach asked for.
    const unsubSettings = useSettingsStore.subscribe(({ terminal }, { terminal: before }) => {
      if (terminal.scrollbackLines !== before.scrollbackLines) attachAgain();
    });

    return () => {
      isDisposed = true;
      cancelAnimationFrame(resizeFrame);
      if (answerTimer !== null) clearTimeout(answerTimer);
      if (shrinkTimer !== null) clearTimeout(shrinkTimer);
      if (link.isAttached && !link.hasExited) ws.send({ type: "terminal_detach", id: terminalId });
      visibility.dispose();
      dimensions.dispose();
      unsubscribe();
      unsubReconnect();
      unsubSettings();
      link.view?.unmount();
      const { body, command, place, room } = link;
      Object.assign(link, new TerminalLink(), { body, command, place, room });
    };
  }, [terminalId, server, panelApi, link]);

  // Another theme, font or display.
  useEffect(() => {
    terminalRenderer.setLook(look);
    if (!link.metrics) return;
    link.metrics = measure(look);
    fitRef.current();
    showSizeRef.current();
    const colors = replyColors(look);
    wsClientOf(server).send({ type: "terminal_colors", id: terminalId, colors });
  }, [look, server, terminalId, link]);

  if (!hasBody) return null;
  return (
    <TerminalScreen
      terminalId={terminalId}
      panelApi={panelApi}
      link={link}
      look={look}
      paths={paths}
      message={message}
      fitRef={fitRef}
      showSizeRef={showSizeRef}
    />
  );
}

/** The room a terminal has in its panel, before it is laid out there. */
const areaIn = ({ width, height }: DockviewPanelApi): Room => ({
  width: width - panelFrame.width,
  height: height - panelFrame.height,
});

/** The colors a program is told when it asks. */
function replyColors({ theme }: TerminalLook): TerminalColors {
  const { foreground, background, cursor, ansi } = theme;
  return { foreground, background, cursor, ansi };
}

interface TerminalScreenProps {
  terminalId: string;
  panelApi: DockviewPanelApi;
  link: TerminalLink;
  look: TerminalLook;
  paths: TerminalPaths | null;
  /** Why the terminal ended, or does not answer. */
  message: string | null;
  fitRef: RefObject<() => void>;
  showSizeRef: RefObject<() => void>;
}

/** The elements of a terminal on screen: its canvas, what takes the input, and the find bar. */
function TerminalScreen({
  terminalId,
  panelApi,
  link,
  look,
  paths,
  message,
  fitRef,
  showSizeRef,
}: TerminalScreenProps) {
  const server = usePanelServer();
  const { data: fileIndexData } = useFileIndexQuery(usePanelWorktree());
  const fileIndex = useMemo(
    () => (fileIndexData ? buildFileIndex(fileIndexData.files) : null),
    [fileIndexData],
  );
  const latest = { look, paths, fileIndex };
  const latestRef = useRef(latest);
  latestRef.current = latest;

  const rootRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const compositionRef = useRef<HTMLDivElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const { command } = link;
  const focusInput = useCallback(() => textareaRef.current?.focus({ preventScroll: true }), []);
  /** Whether the frame's layout is done, so that moving focus costs nothing. */
  const isLaidOutRef = useRef(false);
  usePanelFocusHandler(
    panelApi,
    useCallback(() => {
      if (isLaidOutRef.current || document.activeElement === textareaRef.current) {
        focusInput();
        return;
      }
      afterLayout(() => {
        isLaidOutRef.current = true;
        notifyPanelReady(panelApi.id);
        isLaidOutRef.current = false;
      });
      return "soon";
    }, [focusInput, panelApi]),
  );
  const { barProps: findBarProps, setMatches: setFindMatches } = usePanelFind(rootRef, {
    find: (text, direction, isNew) => command({ type: "search", text, direction, isNew }),
    clear: () => command({ type: "end-search" }),
    close: () => {
      command({ type: "end-search" });
      focusInput();
    },
  });

  useLayoutEffect(() => {
    const container = containerRef.current;
    const textarea = textareaRef.current;
    const composition = compositionRef.current;
    if (!container || !textarea || !composition) return;
    const ws = wsClientOf(server);
    let selection: string | null = null;
    let hovered: FoundLink | null = null;
    let modes = link.state?.modes ?? null;

    const input = new TerminalInput({
      container,
      textarea,
      composition,
      cell: () => {
        const { devicePixelRatio } = latestRef.current.look;
        const { cellWidth = 8, cellHeight = 16 } = link.metrics ?? {};
        return { width: cellWidth / devicePixelRatio, height: cellHeight / devicePixelRatio };
      },
      state: () => link.state,
      send: (data) => {
        if (!link.hasExited) ws.sendTerminalInput(terminalId, data);
      },
      command,
      selection: () => selection,
      clickLink: (event) => {
        if (!hovered) return false;
        openTerminalLink(event, hovered, latestRef.current.paths, server);
        return true;
      },
    });
    const onMessage = (received: ViewMessage) => {
      switch (received.type) {
        case "state": {
          const { modes: now } = received.state;
          if (now.reportsFocus && modes && !modes.reportsFocus) input.reportFocus();
          modes = now;
          return;
        }
        case "selection":
          selection = received.text;
          return;
        case "keys":
          if (!link.hasExited) ws.sendTerminalInput(terminalId, received.data);
          return;
        case "hovered": {
          const { hover, text, index, link: own } = received;
          hovered = own
            ? { url: own, range: null }
            : findLinkAt(text, index, latestRef.current.fileIndex);
          container.style.cursor = hovered ? "pointer" : "";
          command({ type: "show-link", hover, range: hovered?.range ?? null });
          return;
        }
        case "matches":
          setFindMatches({ active: received.active, total: received.total });
          return;
        case "text":
          if (mirrorRef.current) updateMirror(mirrorRef.current, received);
          return;
        default:
          received satisfies never;
      }
    };
    const body: TerminalBody = { container, onMessage };
    link.body = body;
    if (link.canvas) container.prepend(link.canvas);
    // Focus asked for before now found no textarea yet; it waits for this.
    notifyPanelReady(panelApi.id);

    // Typing, clicking or focusing here takes the terminal over from another window showing it, at
    // this view's size. Listened for before the input itself goes out.
    const claim = (event: Event) => {
      if (!link.isAttached || link.hasExited || link.isActive) return;
      if (event instanceof KeyboardEvent && MODIFIER_KEYS.has(event.key)) return;
      link.isActive = true;
      fitRef.current();
      showSizeRef.current();
      if (link.size) ws.send({ type: "terminal_resize", id: terminalId, ...link.size });
    };
    for (const type of CLAIM_EVENTS) container.addEventListener(type, claim, true);
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(([entry]) => {
      const room = entry?.contentRect;
      // A hidden panel has none.
      if (room && room.width > 0) {
        link.room = room;
        showSizeRef.current();
      }
      if (settleTimer !== null) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        const { clientWidth, clientHeight } = container;
        if (clientWidth === 0 || !isOnScreen(panelApi)) return;
        panelFrame.width = panelApi.width - clientWidth;
        panelFrame.height = panelApi.height - clientHeight;
        fitRef.current();
      }, SETTLED_MS);
    });
    observer.observe(container);
    return () => {
      for (const type of CLAIM_EVENTS) container.removeEventListener(type, claim, true);
      observer.disconnect();
      if (settleTimer !== null) clearTimeout(settleTimer);
      input.dispose();
      link.body = null;
    };
  }, [terminalId, server, panelApi, link, command, setFindMatches, fitRef, showSizeRef]);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      // On the padding, the press would then move focus to what holds the terminal
      if (e.target === e.currentTarget) e.preventDefault();
      focusInput();
    },
    [focusInput],
  );
  const { theme, font } = look;
  const background = cssColor(theme.background);

  return (
    <div
      ref={rootRef}
      data-terminal-id={terminalId}
      className="relative h-full w-full overflow-hidden"
    >
      <div
        className="h-full w-full overflow-hidden p-3"
        style={{ backgroundColor: background }}
        onMouseDown={handleMouseDown}
      >
        <div
          ref={containerRef}
          className="relative h-full w-full cursor-text overflow-hidden [contain:strict]"
        >
          <div
            ref={compositionRef}
            hidden
            className="absolute top-0 left-0 z-10 whitespace-pre underline"
            style={{
              backgroundColor: background,
              color: cssColor(theme.foreground),
              fontFamily: font.family,
              fontSize: font.size,
            }}
          />
          <textarea
            ref={textareaRef}
            aria-label="Terminal input"
            aria-multiline={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className="absolute top-0 left-0 h-px w-px resize-none overflow-hidden border-0 p-0 opacity-0 outline-none"
          />
          {/* What the screen says, for screen readers, which cannot read a canvas. */}
          <div ref={mirrorRef} role="list" aria-label="Terminal screen" className="sr-only" />
        </div>
      </div>
      {message && (
        <div
          role="status"
          className="text-muted-foreground absolute inset-x-0 bottom-0 truncate px-3 py-1 text-xs"
          style={{ backgroundColor: background }}
        >
          [{message}]
        </div>
      )}
      {findBarProps && <FindBar label="Find in terminal" {...findBarProps} />}
      <FrozenTerminalBanner terminalId={terminalId} />
    </div>
  );
}

/** Run `run` right after the browser has laid out and painted the next frame. */
function afterLayout(run: () => void): void {
  requestAnimationFrame(() => {
    const { port1, port2 } = new MessageChannel();
    port1.addEventListener("message", run, { once: true });
    port1.start();
    port2.postMessage(null);
  });
}

const sizeOfWindow = (): string => `${innerWidth}x${innerHeight}`;

const cssColor = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;

/** The size of a canvas for a terminal with this much room, in device pixels: some more than it. */
function canvasSizeFor(room: Room, devicePixelRatio: number): CanvasSize {
  const side = (length: number) => {
    const needed = Math.max(1, length * devicePixelRatio);
    const spare = Math.min(CANVAS_STEP, needed / 8);
    return Math.ceil((needed + spare) / CANVAS_STEP) * CANVAS_STEP;
  };
  return { width: side(room.width), height: side(room.height) };
}

/** A canvas is replaced before the terminal needs all of it, in device pixels. */
const CANVAS_MARGIN = 16;

/** Whether a canvas of `size` is too small for a terminal, or much larger than it needs to be. */
function canvasMisfit(
  size: CanvasSize,
  room: Room,
  devicePixelRatio: number,
): "small" | "large" | null {
  const wanted = canvasSizeFor(room, devicePixelRatio);
  const sides = ["width", "height"] as const;
  if (sides.some((side) => room[side] * devicePixelRatio + CANVAS_MARGIN > size[side]))
    return "small";
  return sides.some((side) => wanted[side] < size[side] - CANVAS_STEP * 2) ? "large" : null;
}

/** Have a canvas show its pixels as the display's, whatever size it had before. */
function fitCanvas(canvas: HTMLCanvasElement, size: CanvasSize, devicePixelRatio: number): void {
  Object.assign(canvas.style, {
    width: `${size.width}px`,
    height: `${size.height}px`,
    transform: `scale(${1 / devicePixelRatio})`,
  });
}

let measuring: OffscreenCanvasRenderingContext2D | null = null;
/** The cells of a look, measured as the worker measures them. */
function measure({ font, devicePixelRatio }: TerminalLook): CellMetrics {
  measuring ??= new OffscreenCanvas(1, 1).getContext("2d");
  if (!measuring) throw new Error("Could not create a canvas to measure the font with");
  return measureCell(measuring, font, devicePixelRatio);
}
