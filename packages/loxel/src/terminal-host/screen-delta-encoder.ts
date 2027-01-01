/**
 * Host-side screen-delta encoder and state-sync tracker for a terminal session.
 *
 * Key properties:
 * 1. Snapshots the session's VT core ONCE into a canonical `ScreenGridState`, tracking per-row
 *    FNV-1a hashes and row modification versions (`rowVersions`).
 * 2. Detects vertical scroll shifts (`ScrollShiftHint`) by matching row hashes, so scrolling
 *    output sends a 6-byte shift hint + only newly revealed rows instead of the whole screen.
 * 3. Supports multiple independent subscribers (or one server fan-out) with O(rows) delta checks
 *    and ack-based state sync: on a slow link, late frames are replaced by the newest screen diff
 *    against the subscriber's last acknowledged state — zero backlog!
 */
import { Terminal as HeadlessTerminal } from "@xterm/headless";

import {
  CURSOR_STYLE_TO_BYTE,
  type ScreenGridState,
  type ScrollShiftHint,
  createScreenGrid,
  encodeScreenFrame,
  hashRow,
} from "@/api/terminal-screen-protocol";

import { type ScreenEngine, XtermScreenEngine } from "./screen-engine";

/** Periodic full checksum interval (in delta frames) to catch any hypothetical desync. */
const CHECKSUM_INTERVAL = 30;

/** Max interned styles before resetting the style table with a clean snapshot. */
const MAX_INTERNED_STYLES = 4096;

interface SubscriberSyncState {
  /** Revision last acknowledged by the subscriber (0 = needs full snapshot). */
  ackedRev: number;
  /** Revision currently in flight awaiting ack, or null if ready to send. */
  inFlightRev: number | null;
  /** Number of style entries the subscriber already has. */
  ackedStyleCount: number;
  /** Style count sent in the in-flight frame. */
  inFlightStyleCount: number;
  /** Row hashes of the grid at `ackedRev` (used for exact diff & scroll-shift detection). */
  ackedRowHashes: Uint32Array;
  /** Row hashes of the grid at `inFlightRev` (promoted to `ackedRowHashes` on ack). */
  inFlightRowHashes: Uint32Array | null;
  ackedCols: number;
  ackedRows: number;
  inFlightCols: number;
  inFlightRows: number;
  ackedMetaHash: number;
  inFlightMetaHash: number;
  deltasSinceChecksum: number;
}

function hashMeta(grid: ScreenGridState): number {
  let h = 0x811c9dc5;
  h = Math.imul(h ^ grid.cols, 0x01000193);
  h = Math.imul(h ^ grid.rows, 0x01000193);
  h = Math.imul(h ^ grid.scrollbackLength, 0x01000193);
  h = Math.imul(h ^ grid.scrollbackVersion, 0x01000193);
  h = Math.imul(h ^ grid.cursorX, 0x01000193);
  h = Math.imul(h ^ grid.cursorY, 0x01000193);
  h = Math.imul(h ^ (grid.cursorVisible ? 1 : 0), 0x01000193);
  h = Math.imul(h ^ (grid.cursorBlink ? 1 : 0), 0x01000193);
  h = Math.imul(h ^ CURSOR_STYLE_TO_BYTE[grid.cursorStyle], 0x01000193);
  h = Math.imul(h ^ grid.modes, 0x01000193);
  for (let i = 0; i < grid.title.length; i++) {
    h = Math.imul(h ^ grid.title.charCodeAt(i), 0x01000193);
  }
  return h >>> 0;
}

/**
 * Detect a simple full-region or inner-region scroll shift between `prevHashes` and `currHashes`
 * when it saves transmitting at least 3 rows.
 */
function detectScrollShift(
  prevHashes: Uint32Array,
  currHashes: Uint32Array,
  rows: number,
): ScrollShiftHint | null {
  if (rows < 4) return null;
  // Find changed span [top..bottom]
  let top = 0;
  while (top < rows && prevHashes[top] === currHashes[top]) top++;
  let bottom = rows - 1;
  while (bottom > top && prevHashes[bottom] === currHashes[bottom]) bottom--;
  const span = bottom - top + 1;
  if (span < 4) return null;

  let bestDelta = 0;
  let bestMatches = 2; // require at least 3 matched rows to justify shift

  const maxShift = Math.min(12, span - 2);
  for (let delta = 1; delta <= maxShift; delta++) {
    // Check scroll up (curr[y] === prev[y + delta])
    let upMatches = 0;
    for (let y = top; y <= bottom - delta; y++) {
      if (currHashes[y] === prevHashes[y + delta]) upMatches++;
    }
    if (upMatches > bestMatches) {
      bestMatches = upMatches;
      bestDelta = delta;
    }

    // Check scroll down (curr[y] === prev[y - delta])
    let downMatches = 0;
    for (let y = top + delta; y <= bottom; y++) {
      if (currHashes[y] === prevHashes[y - delta]) downMatches++;
    }
    if (downMatches > bestMatches) {
      bestMatches = downMatches;
      bestDelta = -delta;
    }
  }

  return bestDelta !== 0 ? { top, bottom, delta: bestDelta } : null;
}

/**
 * Maintains the canonical screen grid for one terminal session and generates compact binary
 * screen-snapshot / screen-delta frames for its subscribers.
 */
export class SessionScreenDeltaEncoder {
  readonly grid: ScreenGridState;
  private rowHashes: Uint32Array;
  private metaHash = 0;
  private rev = 0;
  private dirty = true;
  private readonly subscribers = new Map<string, SubscriberSyncState>();

  constructor(
    private readonly terminalId: string,
    private readonly engine: ScreenEngine,
  ) {
    this.grid = createScreenGrid(engine.cols, engine.rows);
    this.rowHashes = new Uint32Array(engine.rows);
  }

  /** Mark that the underlying VT core received output or resized. */
  markDirty(): void {
    this.dirty = true;
  }

  /** Re-snapshot the VT core into `this.grid` if dirty. Returns whether anything visually changed. */
  refresh(): boolean {
    if (!this.dirty) return false;
    this.dirty = false;

    const prevCols = this.grid.cols;
    const prevRows = this.grid.rows;

    // Reset style table before it saturates
    if (this.grid.styles.entries.length > MAX_INTERNED_STYLES) {
      this.grid.styles.reset();
      for (const sub of this.subscribers.values()) {
        sub.ackedRev = 0;
        sub.inFlightRev = null;
      }
    }

    this.engine.snapshotViewport(this.grid);

    const resized = prevCols !== this.grid.cols || prevRows !== this.grid.rows;
    if (resized) {
      this.rowHashes = new Uint32Array(this.grid.rows);
    }

    let anyChanged = resized || this.rev === 0;
    for (let y = 0; y < this.grid.rows; y++) {
      const nextHash = hashRow(this.grid.lines[y]!, this.grid.styles);
      if (nextHash !== this.rowHashes[y]) {
        this.rowHashes[y] = nextHash;
        anyChanged = true;
      }
    }

    const nextMeta = hashMeta(this.grid);
    if (nextMeta !== this.metaHash) {
      this.metaHash = nextMeta;
      anyChanged = true;
    }

    if (anyChanged) {
      this.rev++;
      this.grid.rev = this.rev;
    }
    return anyChanged;
  }

  get currentRev(): number {
    return this.rev;
  }

  addSubscriber(subId: string): void {
    this.subscribers.set(subId, {
      ackedRev: 0,
      inFlightRev: null,
      ackedStyleCount: 1,
      inFlightStyleCount: 1,
      ackedRowHashes: new Uint32Array(0),
      inFlightRowHashes: null,
      ackedCols: 0,
      ackedRows: 0,
      inFlightCols: 0,
      inFlightRows: 0,
      ackedMetaHash: 0,
      inFlightMetaHash: 0,
      deltasSinceChecksum: 0,
    });
  }

  hasSubscriber(subId: string): boolean {
    return this.subscribers.has(subId);
  }

  removeSubscriber(subId: string): void {
    this.subscribers.delete(subId);
  }

  /** Force a full snapshot on the next flush for `subId` (e.g. reconnect, checksum mismatch). */
  requestResync(subId: string): void {
    const sub = this.subscribers.get(subId);
    if (!sub) return;
    sub.ackedRev = 0;
    sub.inFlightRev = null;
    sub.inFlightRowHashes = null;
  }

  /** Acknowledge that `subId` applied frame `rev`. */
  ack(subId: string, rev: number): void {
    const sub = this.subscribers.get(subId);
    if (!sub) return;
    if (sub.inFlightRev !== null && rev === sub.inFlightRev) {
      sub.ackedRev = rev;
      sub.ackedStyleCount = sub.inFlightStyleCount;
      sub.ackedCols = sub.inFlightCols;
      sub.ackedRows = sub.inFlightRows;
      sub.ackedMetaHash = sub.inFlightMetaHash;
      if (sub.inFlightRowHashes) {
        sub.ackedRowHashes = sub.inFlightRowHashes;
        sub.inFlightRowHashes = null;
      }
      sub.inFlightRev = null;
    } else if (rev < sub.ackedRev) {
      // Stale ack from an earlier frame; ignore
    }
  }

  /** Whether `subId` can receive a frame now (not blocked by an in-flight unacked frame). */
  canSend(subId: string): boolean {
    const sub = this.subscribers.get(subId);
    return sub !== undefined && sub.inFlightRev === null;
  }

  /**
   * Build the next screen frame (snapshot or delta) for `subId`, or null if nothing changed or
   * a previous frame is still in flight (state-sync: never queue stale frames behind a slow link!).
   */
  encodeNextFrame(
    subId: string,
    options?: { allowOverwriteInFlight?: boolean },
  ): Uint8Array | null {
    const sub = this.subscribers.get(subId);
    if (!sub) return null;
    if (sub.inFlightRev !== null && !options?.allowOverwriteInFlight) return null;

    this.refresh();

    const needsSnapshot =
      sub.ackedRev === 0 ||
      sub.ackedCols !== this.grid.cols ||
      sub.ackedRows !== this.grid.rows ||
      sub.ackedRowHashes.length !== this.grid.rows;

    if (needsSnapshot) {
      const dirtyRows: number[] = [];
      for (let y = 0; y < this.grid.rows; y++) {
        // Skip totally blank default rows on full snapshot (client clears all rows on snapshot)
        const line = this.grid.lines[y]!;
        let hasContent = line.isWrapped;
        if (!hasContent) {
          for (let x = 0; x < this.grid.cols; x++) {
            if (line.chars[x] !== "" || line.styles[x] !== 0 || line.widths[x] !== 1) {
              hasContent = true;
              break;
            }
          }
        }
        if (hasContent) dirtyRows.push(y);
      }
      const frame = encodeScreenFrame({
        terminalId: this.terminalId,
        rev: this.rev,
        baseRev: 0,
        grid: this.grid,
        styleStartIndex: 1,
        dirtyRows,
        includeChecksum: true,
      });
      sub.inFlightRev = this.rev;
      sub.inFlightStyleCount = this.grid.styles.entries.length;
      sub.inFlightRowHashes = new Uint32Array(this.rowHashes);
      sub.inFlightCols = this.grid.cols;
      sub.inFlightRows = this.grid.rows;
      sub.inFlightMetaHash = this.metaHash;
      sub.deltasSinceChecksum = 0;
      return frame;
    }

    // Already up to date?
    if (sub.ackedRev === this.rev) return null;

    // Diff against sub.ackedRowHashes with optional scroll-shift hint
    const shift = detectScrollShift(sub.ackedRowHashes, this.rowHashes, this.grid.rows);
    const shiftedPrev = new Uint32Array(sub.ackedRowHashes);
    if (shift) {
      const { top, bottom, delta } = shift;
      if (delta > 0) {
        for (let y = top; y <= bottom - delta; y++) shiftedPrev[y] = sub.ackedRowHashes[y + delta]!;
        for (let y = Math.max(top, bottom - delta + 1); y <= bottom; y++) shiftedPrev[y] = 0;
      } else {
        const abs = -delta;
        for (let y = bottom; y >= top + abs; y--) shiftedPrev[y] = sub.ackedRowHashes[y - abs]!;
        for (let y = top; y <= Math.min(bottom, top + abs - 1); y++) shiftedPrev[y] = 0;
      }
    }

    const dirtyRows: number[] = [];
    for (let y = 0; y < this.grid.rows; y++) {
      if (shiftedPrev[y] !== this.rowHashes[y]) dirtyRows.push(y);
    }

    if (dirtyRows.length === 0 && sub.ackedMetaHash === this.metaHash && !shift) {
      // Visual state matches even though rev bumped
      sub.ackedRev = this.rev;
      return null;
    }

    sub.deltasSinceChecksum++;
    const includeChecksum = sub.deltasSinceChecksum >= CHECKSUM_INTERVAL;
    if (includeChecksum) sub.deltasSinceChecksum = 0;

    const frame = encodeScreenFrame({
      terminalId: this.terminalId,
      rev: this.rev,
      baseRev: sub.ackedRev,
      grid: this.grid,
      styleStartIndex: sub.ackedStyleCount,
      scrollShifts: shift ? [shift] : undefined,
      dirtyRows,
      includeChecksum,
    });

    sub.inFlightRev = this.rev;
    sub.inFlightStyleCount = this.grid.styles.entries.length;
    sub.inFlightRowHashes = new Uint32Array(this.rowHashes);
    sub.inFlightCols = this.grid.cols;
    sub.inFlightRows = this.grid.rows;
    sub.inFlightMetaHash = this.metaHash;
    return frame;
  }
}

/**
 * Helper used by `scripts/bench/terminal/scenarios.ts` (B13 & B14) to benchmark real host parse +
 * delta encode CPU and wire bytes directly on recorded sessions.
 */
export function createBenchmarkScreenEncoder(cols: number, rows: number) {
  const emulator = new HeadlessTerminal({ cols, rows, scrollback: 10000, allowProposedApi: true });
  const engine = new XtermScreenEngine(emulator);
  const encoder = new SessionScreenDeltaEncoder("00000000-0000-4000-8000-000000000000", engine);
  const subId = "bench";
  encoder.addSubscriber(subId);

  return {
    write(data: Uint8Array): Promise<void> {
      return new Promise((resolve) => {
        emulator.write(data, () => {
          encoder.markDirty();
          resolve();
        });
      });
    },
    flushDelta(_ackRev: number): Uint8Array | null {
      const frame = encoder.encodeNextFrame(subId);
      if (frame) encoder.ack(subId, encoder.currentRev);
      return frame;
    },
    dispose(): void {
      engine.dispose();
      emulator.dispose();
    },
  };
}
