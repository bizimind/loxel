/**
 * Where a window keeps the layouts it shows, whatever they hold: a dockview's serialized layout
 * (PersistedLayout.tsx) or the tool zones' state (zones/zone-persistence.ts). Each kind has its own
 * storage scope ("prefix"), and each layout is stored per layout key on the window's server:
 *
 * - `layout:session:<windowId>:<prefix>:<key>`: this window's live writes, read back after a
 *   renderer reload.
 * - `layout:canonical:<prefix>:<key>`: the last closed window's, which the server promotes from its
 *   session rows; only the first window alive starts from it, so another window opened meanwhile
 *   cannot take over a layout the first is still changing.
 *
 * Writes are debounced per writer and flushed on swaps, unmount and page hide (with `keepalive`,
 * so the request survives the renderer's teardown).
 */
import * as api from "@/api/client";
import { localConnection, localServerId } from "@/api/local-server";
import { STORAGE_PREFIX } from "@/lib/env";
import { layoutCanonicalKey, layoutSessionKey } from "@/lib/layout-key-schema";
import { IS_FIRST_WINDOW, WINDOW_ID } from "@/lib/window-id";
import {
  type LayoutKey,
  layoutServer,
  layoutStorageKey,
  layoutWorktree,
} from "@/store/active-worktree";
import { registerLayoutCache } from "@/store/worktree-cache";
import { isListedWorktree } from "@/store/worktrees";

const DEBOUNCE_MS = 500;

/** This window's row for `key`'s layout of `prefix`. */
export function layoutSessionRow(prefix: string, key: LayoutKey): string {
  return layoutSessionKey(WINDOW_ID, prefix, layoutStorageKey(key));
}

/** The last closed window's row for `key`'s layout of `prefix`. */
export function layoutCanonicalRow(prefix: string, key: LayoutKey): string {
  return layoutCanonicalKey(prefix, layoutStorageKey(key));
}

/**
 * Whether `key`'s layout is stored where this window's store API reaches: on the window's server,
 * the only one it reaches today. Another server's layout is neither read nor written, so the row
 * of the same path on the window's server is never taken for it; it starts from the default.
 */
export function storedOnWindowServer(key: LayoutKey): boolean {
  return layoutServer(key) === localServerId();
}

/**
 * A stored `{ version, data }` row's data, unchecked, or null when it doesn't parse or has another
 * version.
 */
export function parseVersionedLayout(raw: string, version: number): unknown {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const row = parsed as { version?: unknown; data?: unknown };
    if (row.version !== version) return null;
    return row.data ?? null;
  } catch {
    return null;
  }
}

/**
 * One-shot migration of pre-server-storage localStorage layouts to canonical.
 * Old format: `${STORAGE_PREFIX}-layout:<oldWindowId>:<prefix>:<key>` (or without prefix).
 * Picks any matching legacy entry and copies its raw value to the canonical server slot.
 */
async function migrateLegacyLayout(prefix: string, key: LayoutKey): Promise<string | null> {
  const suffix = `:${prefix}:${layoutStorageKey(key)}`;
  const legacyKeys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k) continue;
    if (!k.startsWith(`${STORAGE_PREFIX}-layout:`)) continue;
    if (k.startsWith(`${STORAGE_PREFIX}-layout:session:`)) continue;
    if (k.startsWith(`${STORAGE_PREFIX}-layout:canonical:`)) continue;
    if (k.endsWith(suffix)) legacyKeys.push(k);
  }
  if (legacyKeys.length === 0) return null;

  let raw: string | null = null;
  for (const k of legacyKeys) {
    const v = localStorage.getItem(k);
    if (v) raw = v;
  }
  if (!raw) {
    for (const k of legacyKeys) localStorage.removeItem(k);
    return null;
  }

  try {
    await api.putStore(layoutCanonicalRow(prefix, key), raw);
    for (const k of legacyKeys) localStorage.removeItem(k);
  } catch {
    // Server unavailable; leave legacy entries in place to retry on next launch.
  }
  return raw;
}

/**
 * Resolve the stored layout to restore for (`prefix`, `key`) in this window, parsed by `parse`
 * (null when a row doesn't hold a usable layout). Lookup order:
 *   1. session for THIS window — survives renderer reloads (Cmd+R).
 *   2. canonical (last-closed-window state) — only consulted when this is the first/only loxel
 *      window alive (or with `useCanonical`); additional windows start with the default.
 *   3. legacy localStorage migration — one-time copy into canonical.
 */
export async function fetchStoredLayout<T>(
  prefix: string,
  key: LayoutKey,
  parse: (raw: string) => T | null,
  useCanonical = IS_FIRST_WINDOW,
): Promise<T | null> {
  if (!storedOnWindowServer(key)) return null;
  try {
    const sessionRaw = await api.getStore(layoutSessionRow(prefix, key));
    if (sessionRaw) {
      const layout = parse(sessionRaw);
      if (layout) return layout;
    }
  } catch {
    /* fall through */
  }

  if (!useCanonical) return null;

  try {
    const canonicalRaw = await api.getStore(layoutCanonicalRow(prefix, key));
    if (canonicalRaw) {
      const layout = parse(canonicalRaw);
      if (layout) return layout;
    }
  } catch {
    /* fall through */
  }

  const legacyRaw = await migrateLegacyLayout(prefix, key);
  return legacyRaw ? parse(legacyRaw) : null;
}

/**
 * The layouts this window has shown, per storage prefix, shared by every layout of that prefix:
 * the editor area remounts on every worktree switch, and with its own cache it would fetch its
 * layout from the server each time before it could render. A cached layout is the one in the
 * window's session row (the zones' may also be a default not yet written; the editor area's never
 * is, so a tab opened there in the background starts from the layout a closed window left): only
 * this window writes its session rows, and a worktree's rows deleted with it are dropped from the
 * cache too (`purgeWorktreeCache`, and `forgetIfRemoved` for a layout left after its worktree was
 * removed).
 */
const sharedLayoutCaches = new Map<string, Map<LayoutKey, unknown>>();

/** The window's cache of `prefix`'s layouts. Its values are what that prefix's layout stores. */
export function sharedLayoutCache<T>(prefix: string): Map<LayoutKey, T> {
  let cache = sharedLayoutCaches.get(prefix);
  if (!cache) {
    cache = new Map();
    sharedLayoutCaches.set(prefix, cache);
    // Registered for the window's lifetime, like the cache itself, so its entries are purged with
    // their worktrees.
    registerLayoutCache(cache);
  }
  // Every value set in a prefix's cache comes from that prefix's own layout type.
  return cache as Map<LayoutKey, T>;
}

/**
 * Drop a removed worktree's layout, which may have changed since its purge, so a worktree recreated
 * at its path starts fresh.
 */
export function forgetIfRemoved(cache: Map<LayoutKey, unknown>, key: LayoutKey): void {
  const worktree = layoutWorktree(key);
  if (worktree && !isListedWorktree(worktree)) cache.delete(key);
}

/** Where a restored layout came from: the server, the window's cache, or the default. */
export type LayoutSource = "server" | "cache" | "default";

/**
 * Whether a layout just restored or created is written to the window's session at once: when it
 * came from the server, or is the default of the first-and-only window. Both mean the window's
 * starting state is meaningful and should survive promote-on-close. Additional (non-first) windows
 * that start from a default don't write until something changes, so they can't clobber canonical.
 * A layout from the window's cache is never written: it is already in the session row, or is such
 * a default.
 */
export function persistsOnRestore(source: LayoutSource): boolean {
  return source === "server" || (source === "default" && IS_FIRST_WINDOW);
}

/**
 * Writes one prefix's layouts to this window's session rows: debounced, with the pending writes
 * flushed at once on demand or with `keepalive` when the page goes away. Writes to a layout stored
 * on another server are dropped (see `storedOnWindowServer`).
 */
export class LayoutWriter {
  private readonly pending = new Map<string, string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly prefix: string) {}

  /** Write `snapshot` for `key` after the debounce, replacing a pending write of the same key. */
  queue(key: LayoutKey, snapshot: string): void {
    if (!storedOnWindowServer(key)) return;
    this.pending.set(layoutSessionRow(this.prefix, key), snapshot);
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, DEBOUNCE_MS);
  }

  /** Write `snapshot` for `key` now, after the pending writes. */
  writeNow(key: LayoutKey, snapshot: string): void {
    if (!storedOnWindowServer(key)) return;
    this.flush();
    api.putStore(layoutSessionRow(this.prefix, key), snapshot).catch(() => {});
  }

  /** Drain pending writes via the normal API client (regular fetch). */
  flush(): void {
    this.clearTimer();
    if (this.pending.size === 0) return;
    const payloads = Array.from(this.pending.entries());
    this.pending.clear();
    for (const [row, snapshot] of payloads) {
      api.putStore(row, snapshot).catch(() => {
        // Server unreachable — orphan recovery on next boot promotes the most
        // recent persisted snapshot, so a single dropped write isn't fatal.
      });
    }
  }

  /**
   * Drain pending writes during page unload. Uses fetch keepalive so the request survives renderer
   * teardown — a regular fetch can be cancelled when the BrowserWindow is destroyed, dropping the
   * user's most recent edit. Body limit is 64KB per request, well above any realistic layout size.
   */
  flushOnUnload(): void {
    this.clearTimer();
    if (this.pending.size === 0) return;
    for (const [row, snapshot] of this.pending) {
      try {
        // The window's own server, the one `storedOnWindowServer` lets layouts be written to.
        void fetch(localConnection().apiUrl(`/stores/${encodeURIComponent(row)}`), {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ value: snapshot }),
          keepalive: true,
        });
      } catch {
        // ignore — orphan recovery picks up the most recent on next server boot
      }
    }
    this.pending.clear();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
