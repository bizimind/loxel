/**
 * Renders the window's plugin pages outside the layouts, so a worktree switch doesn't reload them
 * (store/plugin-pages.ts). Each page is in a fixed-position host laid over its panel's slot with
 * CSS anchor positioning, as browser pages are, and hidden while the slot isn't shown.
 */
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { PANEL_OWNER_ATTR, focusAreaProps } from "@/lib/focus-targets";
import { frontendLog } from "@/lib/frontend-logger";
import { notifyPanelReady, registerPanelFocus } from "@/lib/panel-focus";
import { openForPlugin, pluginWorktree } from "@/lib/plugin-panels";
import { readPluginTheme } from "@/lib/plugin-theme";
import { onWebviewFocus } from "@/lib/webview-focus";
import { REVIEW_INTERVAL_MS, reviewHiddenPluginPages } from "@/store/plugin-page-budget";
import {
  PLUGIN_PAGE_ATTR,
  type PluginPageEntry,
  setPluginPageContents,
  setPluginPageShown,
  usePluginPages,
} from "@/store/plugin-pages";
import { usePluginPanel, usePluginsStore } from "@/store/plugins";
import { useProjectStore } from "@/store/projects";
import { useSettingsStore } from "@/store/settings-store";
import { useUIStore } from "@/store/ui";
import { useWorktreeStore } from "@/store/worktrees";

const log = frontendLog.child("ui");

/** Mounted once per window, after the layouts, so the pages stack over their slots. */
export function PluginPagePool() {
  const pages = usePluginPages((s) => s.pages);
  const darkMode = useUIStore((s) => s.darkMode);
  const themes = useSettingsStore((s) => s.themes);

  // Before any page loads, so main has a theme to start it with.
  useLayoutEffect(() => window.electronAPI?.setPluginTheme(readPluginTheme()), []);
  // A frame later, once the new theme's styles apply.
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      window.electronAPI?.setPluginTheme(readPluginTheme()),
    );
    return () => cancelAnimationFrame(frame);
  }, [darkMode, themes]);

  useEffect(() => window.electronAPI?.onPluginOpen(openForPlugin), []);

  // Keep hidden pages within their memory budget.
  useEffect(() => {
    const review = () =>
      void reviewHiddenPluginPages().catch((error: unknown) => {
        log.warn("Could not review hidden plugin pages", { error: String(error) });
      });
    const timer = setInterval(review, REVIEW_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  return Object.values(pages).map((page) => <PluginPageHost key={page.key} page={page} />);
}

/** The parts of Electron's `<webview>` used here. */
interface PluginWebview extends HTMLElement {
  getWebContentsId: () => number;
}

const PluginPageHost = memo(function PluginPageHost({ page }: { page: PluginPageEntry }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { slot, key } = page;
  const isTab = usePluginPanel(page.panel)?.panel.place === "editor";

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const show = (shown: boolean) => {
      setShown(host, shown);
      setPluginPageShown(key, shown);
    };
    if (slot) return followSlot(slot.element, host, show);
    show(false);
  }, [slot, key]);

  // Focus moving into a webview fires no focus event in the window.
  useEffect(() => {
    if (!slot) return;
    const offFocus = onWebviewFocus(() => {
      if (hostRef.current?.contains(document.activeElement)) slot.onFocus?.();
    });
    const offHandler = registerPanelFocus(slot.panelId, () => {
      hostRef.current?.querySelector<HTMLElement>("webview")?.focus();
      return true;
    });
    return () => {
      offFocus();
      offHandler();
    };
  }, [slot]);

  return (
    <div
      ref={hostRef}
      className="plugin-page-host"
      tabIndex={-1}
      data-place={isTab ? "editor" : undefined}
      {...{ [PLUGIN_PAGE_ATTR]: key }}
      {...(isTab ? focusAreaProps("center") : {})}
      {...(slot ? { [PANEL_OWNER_ATTR]: slot.panelId } : {})}
    >
      {page.loaded && <PluginPageView page={page} />}
    </div>
  );
});

function PluginPageView({ page }: { page: PluginPageEntry }) {
  const known = usePluginPanel(page.panel);
  const generation = usePluginsStore(
    (s) => s.plugins.find((plugin) => plugin.id === known?.plugin.id)?.generation ?? 0,
  );
  const [restarts, setRestarts] = useState(0);
  const [crashed, setCrashed] = useState(false);
  if (!known) return null;
  if (crashed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-foreground text-[13px] font-medium">{known.plugin.name} stopped</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setCrashed(false);
            setRestarts(restarts + 1);
          }}
        >
          Reload
        </Button>
      </div>
    );
  }
  return (
    <PluginWebviewElement
      // A new element loads the page again.
      key={`${generation}-${restarts}`}
      page={page}
      pluginId={known.plugin.id}
      panelId={known.panel.id}
      file={known.panel.page}
      onCrash={() => setCrashed(true)}
    />
  );
}

/** How much of a page's console is logged, until the page loads again. */
const MAX_LOGGED_MESSAGES = 50;
const MAX_LOGGED_LENGTH = 1000;

function PluginWebviewElement({
  page,
  pluginId,
  panelId,
  file,
  onCrash,
}: {
  page: PluginPageEntry;
  pluginId: string;
  panelId: string;
  file: string;
  onCrash: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const active = useWorktreeStore((s) => s.activeWorktree);
  const byProject = useWorktreeStore((s) => s.byProject);
  const projects = useProjectStore((s) => s.projects);
  const worktree = JSON.stringify(pluginWorktree(page.worktree ?? active, projects, byProject));
  const { key, input } = page;
  const worktreePath = (page.worktree ?? active)?.path ?? null;

  // A webview attaches as soon as it is in the page, and main must know the page by then. So it is
  // rendered only once main was told.
  const [announced, setAnnounced] = useState(false);
  useLayoutEffect(() => {
    window.electronAPI?.setPluginPage({
      key,
      pluginId,
      panelId,
      worktree: JSON.parse(worktree),
      worktreePath,
      input,
    });
    setAnnounced(true);
  }, [key, pluginId, panelId, worktree, worktreePath, input]);

  const onCrashRef = useRef(onCrash);
  useEffect(() => {
    onCrashRef.current = onCrash;
  });
  useEffect(() => {
    const view = ref.current as PluginWebview | null;
    if (!view) return;
    const onReady = () => {
      setPluginPageContents(key, view.getWebContentsId());
      const slot = usePluginPages.getState().pages[key]?.slot;
      if (slot) notifyPanelReady(slot.panelId);
    };
    const onGone = () => onCrashRef.current();
    let logged = 0;
    const onConsole = (event: Event) => {
      const { level, message } = event as Event & { level: number; message: string };
      // Warnings and errors, for the plugin's author. Limited, as every window and a file get them.
      if (level < 2 || logged >= MAX_LOGGED_MESSAGES) return;
      logged++;
      log.warn(`Plugin ${pluginId}: ${message.slice(0, MAX_LOGGED_LENGTH)}`);
    };
    view.addEventListener("dom-ready", onReady);
    view.addEventListener("render-process-gone", onGone);
    view.addEventListener("console-message", onConsole);
    return () => {
      view.removeEventListener("dom-ready", onReady);
      view.removeEventListener("render-process-gone", onGone);
      view.removeEventListener("console-message", onConsole);
    };
  }, [key, pluginId, announced]);

  if (!announced) return null;
  return (
    <webview
      ref={ref}
      // Names the page to main, which puts it in the plugin's own session.
      partition={key}
      src={`loxel-plugin://${pluginId}/${file}`}
      style={{ display: "flex", flex: 1 }}
    />
  );
}

let anchorCount = 0;

/**
 * Keep `host` over `slot`, and shown only while the slot is. A slot that isn't shown has no size.
 * The host then keeps its last box, so the page doesn't lay out again. Returns a stop function.
 */
function followSlot(
  slot: HTMLElement,
  host: HTMLElement,
  show: (shown: boolean) => void,
): () => void {
  const anchor = `--plugin-slot-${anchorCount++}`;
  slot.style.setProperty("anchor-name", anchor);
  let box: DOMRect | null = null;
  const sides = ["left", "top", "width", "height"] as const;

  const hold = () => {
    host.style.removeProperty("position-anchor");
    if (box) for (const side of sides) host.style[side] = `${box[side]}px`;
  };
  const follow = () => {
    const next = slot.getBoundingClientRect();
    const isShown = next.width > 0 && next.height > 0;
    if (isShown) {
      box = next;
      host.style.setProperty("position-anchor", anchor);
      for (const side of sides) host.style[side] = "";
    } else hold();
    show(isShown);
  };
  const observer = new ResizeObserver(follow);
  observer.observe(slot);
  follow();
  return () => {
    observer.disconnect();
    hold();
  };
}

/**
 * `visibility: hidden` also hides the page to Chromium, which then throttles it like a background
 * tab.
 */
function setShown(host: HTMLElement, shown: boolean): void {
  const active = document.activeElement;
  // Or typing would go on reaching the hidden page.
  if (!shown && active instanceof HTMLElement && host.contains(active)) active.blur();
  host.style.visibility = shown ? "" : "hidden";
}
