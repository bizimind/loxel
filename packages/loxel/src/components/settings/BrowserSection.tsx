import { XIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { hostOf } from "@/components/browser/BrowserBookmarks";
import { muteLabel, useActiveNotificationMutes } from "@/components/notifications/site-mute";
import { browserControlSitesSchema } from "@/electron/browser-control-protocol";
import {
  MEDIA_DEVICES,
  type MediaDevice,
  mediaDecisionSchema,
} from "@/electron/browser-media-protocol";
import { notificationSiteDecisionSchema } from "@/electron/browser-notification-protocol";
import { type SiteDecision, siteDecisionSchema } from "@/electron/site-permission-protocol";
import { frontendLog } from "@/lib/frontend-logger";
import { LOXEL_SCHEME } from "@/loxel-link";
import { BUDGET_PROFILES } from "@/store/browser-page-budget";
import {
  BACKGROUND_TABS_MODES,
  type BackgroundTabsMode,
  isBackgroundTabsMode,
  useSettingsStore,
} from "@/store/settings-store";

const log = frontendLog.child("ui");

const MODE_LABELS: Record<BackgroundTabsMode, string> = {
  "save-memory": "Save memory",
  balanced: "Balanced",
  "keep-running": "Keep running",
};

/** What a Background Tabs mode allows, from its budget (see store/browser-page-budget.ts). */
function modeHint(mode: BackgroundTabsMode): string {
  const { memoryShare, freezeAfterMs } = BUDGET_PROFILES[mode];
  const minutes = freezeAfterMs === null ? null : Math.round(freezeAfterMs / 60_000);
  const pause =
    minutes === null
      ? "Tabs never pause."
      : `Busy tabs pause after ${minutes === 1 ? "a minute" : `${minutes} minutes`}.`;
  return `Up to ${Math.round(memoryShare * 100)}% of this Mac's memory. ${pause}`;
}

const DEVICE_LABELS: Record<MediaDevice, string> = { camera: "Camera", microphone: "Microphone" };

const byHost = (a: string, b: string) => hostOf(a).localeCompare(hostOf(b));

/** The sites that asked for the camera or microphone, each device's decision changeable. */
function MediaSites() {
  const sites = useSettingsStore((s) => s.browser.mediaSites);
  const setMediaSite = useSettingsStore((s) => s.setMediaSite);
  const origins = Object.keys(sites).toSorted(byHost);

  return (
    <div className="space-y-1.5">
      <label className="text-muted-foreground text-xs">Camera and Microphone</label>
      <p className="text-muted-foreground text-[10px]">
        Sites ask before they use your camera or microphone, such as for a video call. Choose Ask to
        have a site ask again, or remove it to forget it.
      </p>
      {origins.length === 0 ? (
        <p className="text-muted-foreground pt-1 text-xs">No sites allowed or blocked yet.</p>
      ) : (
        <div className="space-y-1 pt-1">
          {origins.map((origin) => (
            <div key={origin} className="flex items-center gap-2">
              <span className="text-foreground min-w-0 flex-1 truncate text-xs" title={origin}>
                {hostOf(origin)}
              </span>
              {MEDIA_DEVICES.map((device) => (
                <select
                  key={device}
                  aria-label={`${DEVICE_LABELS[device]} for ${hostOf(origin)}`}
                  title={DEVICE_LABELS[device]}
                  value={sites[origin]?.[device] ?? "ask"}
                  onChange={(e) => {
                    const decision = mediaDecisionSchema.safeParse(e.target.value);
                    setMediaSite(origin, [device], decision.success ? decision.data : null);
                  }}
                  className="border-input bg-background text-foreground block h-7 rounded border px-1 text-xs"
                >
                  <option value="ask">{DEVICE_LABELS[device]}: Ask</option>
                  <option value="allow">{DEVICE_LABELS[device]}: Allow</option>
                  <option value="block">{DEVICE_LABELS[device]}: Block</option>
                </select>
              ))}
              <button
                title="Remove"
                aria-label={`Remove ${hostOf(origin)} from camera and microphone`}
                className="text-muted-foreground hover:text-foreground rounded p-1"
                onClick={() => setMediaSite(origin, MEDIA_DEVICES, null)}
              >
                <XIcon className="size-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A site's Allow / Block, which it can change, and Remove, which forgets it so it asks again. */
function SiteDecisionRow({
  origin,
  detail,
  label,
  decision,
  onChange,
}: {
  origin: string;
  /** What the decision is about, after the site's name (`zoommtg: links`). */
  detail?: string;
  /** The accessible name of what is decided, such as "Local network". */
  label: string;
  decision: SiteDecision;
  onChange: (decision: SiteDecision | null) => void;
}) {
  const name = detail ? `${hostOf(origin)} ${detail}` : hostOf(origin);
  return (
    <div className="flex items-center gap-2">
      <span className="text-foreground min-w-0 flex-1 truncate text-xs" title={origin}>
        {hostOf(origin)}
        {detail && <span className="text-muted-foreground"> · {detail}</span>}
      </span>
      <select
        aria-label={`${label} for ${name}`}
        value={decision}
        onChange={(e) => {
          const parsed = siteDecisionSchema.safeParse(e.target.value);
          if (parsed.success) onChange(parsed.data);
        }}
        className="border-input bg-background text-foreground block h-7 rounded border px-1 text-xs"
      >
        <option value="allow">Allow</option>
        <option value="block">Block</option>
      </select>
      <button
        title="Remove"
        aria-label={`Remove ${name} from ${label.toLowerCase()}`}
        className="text-muted-foreground hover:text-foreground rounded p-1"
        onClick={() => onChange(null)}
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

/** The sites that asked to open links in other apps, by the link's scheme. */
function ExternalAppSites() {
  const sites = useSettingsStore((s) => s.browser.externalAppSites);
  const setExternalAppSite = useSettingsStore((s) => s.setExternalAppSite);
  const rows = Object.keys(sites)
    .toSorted(byHost)
    .flatMap((origin) =>
      Object.entries(sites[origin] ?? {})
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([scheme, decision]) => ({ origin, scheme, decision })),
    );

  return (
    <div className="space-y-1.5">
      <label className="text-muted-foreground text-xs">Other Apps</label>
      <p className="text-muted-foreground text-[10px]">
        Sites ask before a link opens another app, such as a meeting link opening Zoom, or switches
        Loxel to another tab or worktree, and only right after you click or type in the page. Remove
        a site to have it ask again.
      </p>
      {rows.length === 0 ? (
        <p className="text-muted-foreground pt-1 text-xs">No sites allowed or blocked yet.</p>
      ) : (
        <div className="space-y-1 pt-1">
          {rows.map(({ origin, scheme, decision }) => (
            <SiteDecisionRow
              key={`${origin} ${scheme}`}
              origin={origin}
              detail={scheme === LOXEL_SCHEME ? "Loxel tabs and worktrees" : `${scheme}: links`}
              label="Other apps"
              decision={decision}
              onChange={(next) => setExternalAppSite(origin, scheme, next)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** The sites that asked to reach this Mac and the local network. */
function LocalNetworkSites() {
  const sites = useSettingsStore((s) => s.browser.localNetworkSites);
  const setLocalNetworkSite = useSettingsStore((s) => s.setLocalNetworkSite);
  const origins = Object.keys(sites).toSorted(byHost);

  return (
    <div className="space-y-1.5">
      <label className="text-muted-foreground text-xs">Local Network</label>
      <p className="text-muted-foreground text-[10px]">
        Sites on the internet ask before they connect to apps on this Mac, such as your dev servers,
        or to devices on your local network, such as a router or printer. Pages on this Mac or your
        local network never ask. Remove a site to have it ask again.
      </p>
      {origins.length === 0 ? (
        <p className="text-muted-foreground pt-1 text-xs">No sites allowed or blocked yet.</p>
      ) : (
        <div className="space-y-1 pt-1">
          {origins.map((origin) => (
            <SiteDecisionRow
              key={origin}
              origin={origin}
              label="Local network"
              decision={sites[origin] ?? "block"}
              onChange={(next) => setLocalNetworkSite(origin, next)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** The sites browser control is always allowed on, from main, which keeps them encrypted. */
function useBrowserControlSites(): { sites: string[]; revoke: (site: string) => void } {
  const [sites, setSites] = useState<string[]>([]);
  const refresh = useCallback(async () => {
    const electron = window.electronAPI;
    if (!electron) return;
    try {
      const parsed = browserControlSitesSchema.safeParse(await electron.getBrowserControlSites());
      if (parsed.success) setSites(parsed.data.toSorted(byHost));
      else log.warn("Ignoring malformed browser control sites", { error: parsed.error.message });
    } catch (error) {
      log.warn("Could not read browser control sites", {
        error: error instanceof Error ? error : undefined,
      });
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const revoke = useCallback(
    (site: string) => {
      window.electronAPI?.revokeBrowserControlSite(site);
      void refresh();
    },
    [refresh],
  );
  return { sites, revoke };
}

/** The sites browser control is always allowed on, each revocable. Only in the desktop app. */
function BrowserControlSites() {
  const { sites, revoke } = useBrowserControlSites();
  return (
    <div className="space-y-1.5">
      <label className="text-muted-foreground text-xs">Browser Control</label>
      <p className="text-muted-foreground text-[10px]">
        Programs in your terminals, such as coding agents, ask before they control a browser tab,
        and act with your logins on its site. On these sites you chose Always allow, so they
        don&apos;t ask. Revoke a site to have them ask again, and end its control now.
      </p>
      {sites.length === 0 ? (
        <p className="text-muted-foreground pt-1 text-xs">No sites always allowed.</p>
      ) : (
        <div className="space-y-1 pt-1">
          {sites.map((site) => (
            <div key={site} className="flex items-center gap-2">
              <span className="text-foreground min-w-0 flex-1 truncate text-xs" title={site}>
                {hostOf(site)}
              </span>
              <button
                aria-label={`Revoke browser control on ${hostOf(site)}`}
                className="text-muted-foreground hover:text-foreground shrink-0 rounded px-1 text-xs underline-offset-2 hover:underline"
                onClick={() => revoke(site)}
              >
                Revoke
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function BrowserSection() {
  const sites = useSettingsStore((s) => s.browser.notificationSites);
  const setNotificationSite = useSettingsStore((s) => s.setNotificationSite);
  const setNotificationMute = useSettingsStore((s) => s.setNotificationMute);
  const mutes = useActiveNotificationMutes();
  const origins = Object.keys(sites).toSorted(byHost);
  const backgroundTabs = useSettingsStore((s) => s.browser.backgroundTabs);
  const setBackgroundTabs = useSettingsStore((s) => s.setBackgroundTabs);

  return (
    <div className="space-y-5">
      <div>
        <h3 className="text-foreground text-sm font-medium">Browser</h3>
        <p className="text-muted-foreground mt-1 text-xs">Configure browser panels.</p>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="browser-background-tabs" className="text-muted-foreground text-xs">
          Background Tabs
        </label>
        <p className="text-muted-foreground text-[10px]">
          Browser tabs of other tasks, or of Home, keep running while you work elsewhere. Past the
          memory limit, the biggest tabs you haven&apos;t seen for longest are unloaded and reload
          when you come back. Tabs that keep using CPU are paused. Tabs that can notify you are
          unloaded last. Those tabs, pages on this Mac (dev servers), tabs playing sound and tabs
          with DevTools open are never paused. Tabs under browser control are never paused or
          unloaded.
        </p>
        <select
          id="browser-background-tabs"
          value={backgroundTabs}
          onChange={(e) => {
            if (isBackgroundTabsMode(e.target.value)) setBackgroundTabs(e.target.value);
          }}
          className="border-input bg-background text-foreground block h-7 rounded border px-1 text-xs"
        >
          {BACKGROUND_TABS_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {MODE_LABELS[mode]}
            </option>
          ))}
        </select>
        <p className="text-muted-foreground text-[10px]">{modeHint(backgroundTabs)}</p>
      </div>

      <div className="space-y-1.5">
        <label className="text-muted-foreground text-xs">Notifications</label>
        <p className="text-muted-foreground text-[10px]">
          Sites you allowed show their notifications in the notification center, with a badge on
          their tab and worktree. Right-click a site's notification to mute or snooze it. Remove a
          site to have it ask again.
        </p>
        {origins.length === 0 ? (
          <p className="text-muted-foreground pt-1 text-xs">No sites have asked yet.</p>
        ) : (
          <div className="space-y-1 pt-1">
            {origins.map((origin) => (
              <div key={origin} className="flex items-center gap-2">
                <span className="text-foreground min-w-0 flex-1 truncate text-xs" title={origin}>
                  {hostOf(origin)}
                </span>
                {mutes[origin] && (
                  <>
                    <span className="text-muted-foreground shrink-0 text-[10px]">
                      {muteLabel(mutes[origin], Date.now())}
                    </span>
                    <button
                      aria-label={`Unmute ${hostOf(origin)}`}
                      className="text-muted-foreground hover:text-foreground shrink-0 rounded px-1 text-[10px] underline-offset-2 hover:underline"
                      onClick={() => setNotificationMute(origin, null)}
                    >
                      Unmute
                    </button>
                  </>
                )}
                <select
                  aria-label={`Notifications from ${hostOf(origin)}`}
                  value={sites[origin]}
                  onChange={(e) => {
                    const decision = notificationSiteDecisionSchema.safeParse(e.target.value);
                    if (decision.success) setNotificationSite(origin, decision.data);
                  }}
                  className="border-input bg-background text-foreground block h-7 rounded border px-1 text-xs"
                >
                  <option value="allow">Allow</option>
                  <option value="block">Block</option>
                </select>
                <button
                  title="Remove"
                  aria-label={`Remove ${hostOf(origin)}`}
                  className="text-muted-foreground hover:text-foreground rounded p-1"
                  onClick={() => setNotificationSite(origin, null)}
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <MediaSites />
      <ExternalAppSites />
      <LocalNetworkSites />
      {window.electronAPI && <BrowserControlSites />}
    </div>
  );
}
