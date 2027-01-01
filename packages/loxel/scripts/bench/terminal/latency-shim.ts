/**
 * Network latency, jitter, stall, and connection-drop shim for simulating remote Loxel servers
 * (20–200 ms RTT, ±50% jitter, dropped connections) between a client WebSocket and the Loxel
 * server. Listens on an ephemeral free port (never 7434 or 5173) and accounts exact bytes in both
 * directions.
 */
import type { Server, ServerWebSocket } from "bun";

export interface LatencyShimConfig {
  /** Base round-trip time in ms (split equally: rttMs/2 each way). */
  rttMs: number;
  /** Fractional jitter around one-way delay (e.g. 0.5 for ±50%). */
  jitterFraction?: number;
  /** Deterministic PRNG seed for reproducible jitter. */
  seed?: number;
  /** Extra headers (e.g. Authorization Bearer secret) forwarded to the upstream Loxel server. */
  upstreamHeaders?: Record<string, string>;
}

export interface LatencyShimStats {
  serverToClientBytes: number;
  clientToServerBytes: number;
  serverToClientFrames: number;
  clientToServerFrames: number;
  connections: number;
  dropsInjected: number;
}

interface QueuedDelivery {
  deliverAt: number;
  ws: ServerWebSocket<ProxySocketData>;
  direction: "c2s" | "s2c";
  payload: string | Uint8Array<ArrayBuffer>;
}

interface ProxySocketData {
  upstreamUrl: string;
  headers: Record<string, string>;
  upstream: WebSocket | null;
  pendingFromClient: (string | Uint8Array<ArrayBuffer>)[];
  closed: boolean;
  /** FIFO delivery tail timestamps so per-link ordering is preserved like TCP while adding jitter. */
  c2sNextDeliveryAt: number;
  s2cNextDeliveryAt: number;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class WebSocketLatencyShim {
  private readonly server: Server<ProxySocketData>;
  private readonly sockets = new Set<ServerWebSocket<ProxySocketData>>();
  private readonly deliveryQueue: QueuedDelivery[] = [];
  private pumpTimer: ReturnType<typeof setInterval> | null = null;
  private rng: () => number;
  private config: { rttMs: number; jitterFraction: number; seed: number };
  private readonly upstreamHeaders: Record<string, string>;
  private stalledUntil = 0;
  private stats: LatencyShimStats = {
    serverToClientBytes: 0,
    clientToServerBytes: 0,
    serverToClientFrames: 0,
    clientToServerFrames: 0,
    connections: 0,
    dropsInjected: 0,
  };

  constructor(
    private readonly targetHttpOrigin: string,
    config: LatencyShimConfig,
  ) {
    this.config = {
      rttMs: config.rttMs,
      jitterFraction: config.jitterFraction ?? 0,
      seed: config.seed ?? 1337,
    };
    this.upstreamHeaders = { ...(config.upstreamHeaders ?? {}) };
    this.rng = mulberry32(this.config.seed);

    const targetWsOrigin = targetHttpOrigin.replace(/^http/, "ws");
    const sockets = this.sockets;
    const stats = this.stats;
    const extraUpstreamHeaders = this.upstreamHeaders;
    const scheduleC2S = (
      ws: ServerWebSocket<ProxySocketData>,
      payload: string | Uint8Array<ArrayBuffer>,
    ) => this.scheduleClientToServer(ws, payload);
    const scheduleS2C = (
      ws: ServerWebSocket<ProxySocketData>,
      payload: string | Uint8Array<ArrayBuffer>,
    ) => this.scheduleServerToClient(ws, payload);

    this.server = Bun.serve<ProxySocketData>({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req, srv) {
        const url = new URL(req.url);
        if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
          const headers: Record<string, string> = { ...extraUpstreamHeaders };
          const auth = req.headers.get("authorization");
          if (auth) headers.authorization = auth;
          const cookie = req.headers.get("cookie");
          if (cookie) headers.cookie = cookie;
          const upgraded = srv.upgrade(req, {
            data: {
              upstreamUrl: `${targetWsOrigin}${url.pathname}${url.search}`,
              headers,
              upstream: null,
              pendingFromClient: [],
              closed: false,
              c2sNextDeliveryAt: 0,
              s2cNextDeliveryAt: 0,
            },
          });
          if (upgraded) return undefined;
          return new Response("Upgrade failed", { status: 400 });
        }
        // Proxy HTTP requests straight through so a renderer pointed at the shim loads normally.
        const upstreamRes = await fetch(`${targetHttpOrigin}${url.pathname}${url.search}`, {
          method: req.method,
          headers: req.headers,
          body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
        });
        return new Response(upstreamRes.body, {
          status: upstreamRes.status,
          headers: upstreamRes.headers,
        });
      },
      websocket: {
        open(ws) {
          sockets.add(ws);
          stats.connections++;
          const data = ws.data;
          // Bun's WebSocket constructor accepts headers in its options object.
          const upstream = new WebSocket(data.upstreamUrl, {
            headers: data.headers,
          } as unknown as string[]);
          upstream.binaryType = "arraybuffer";
          data.upstream = upstream;

          upstream.addEventListener("open", () => {
            for (const queued of data.pendingFromClient) {
              scheduleC2S(ws, queued);
            }
            data.pendingFromClient = [];
          });

          upstream.addEventListener("message", (ev) => {
            const payload =
              typeof ev.data === "string"
                ? ev.data
                : ev.data instanceof ArrayBuffer
                  ? new Uint8Array(ev.data)
                  : new Uint8Array(ev.data as Uint8Array);
            const len =
              typeof payload === "string" ? Buffer.byteLength(payload) : payload.byteLength;
            stats.serverToClientBytes += len;
            stats.serverToClientFrames++;
            scheduleS2C(ws, payload);
          });

          upstream.addEventListener("close", (ev) => {
            if (!data.closed) {
              data.closed = true;
              ws.close(ev.code || 1000, ev.reason);
            }
          });

          upstream.addEventListener("error", () => {
            if (!data.closed) {
              data.closed = true;
              ws.close(1011, "Upstream error");
            }
          });
        },
        message(ws, msg) {
          const payload: string | Uint8Array<ArrayBuffer> =
            typeof msg === "string" ? msg : new Uint8Array(msg);
          const len = typeof payload === "string" ? Buffer.byteLength(payload) : payload.byteLength;
          stats.clientToServerBytes += len;
          stats.clientToServerFrames++;
          const data = ws.data;
          if (!data.upstream || data.upstream.readyState !== WebSocket.OPEN) {
            data.pendingFromClient.push(payload);
            return;
          }
          scheduleC2S(ws, payload);
        },
        close(ws) {
          sockets.delete(ws);
          const data = ws.data;
          data.closed = true;
          try {
            data.upstream?.close();
          } catch {
            // ignore
          }
        },
      },
    });
  }

  get port(): number {
    return this.server.port ?? 0;
  }

  get wsOrigin(): string {
    return `ws://127.0.0.1:${this.port}`;
  }

  get httpOrigin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  updateConfig(patch: Partial<LatencyShimConfig>): void {
    this.config = { ...this.config, ...patch };
    if (patch.seed !== undefined) this.rng = mulberry32(patch.seed);
  }

  /** Pause delivery in both directions for `durationMs` to simulate a network stall. */
  injectStall(durationMs: number): void {
    this.stalledUntil = Math.max(this.stalledUntil, performance.now() + durationMs);
  }

  /** Abruptly close all active proxied WebSockets to simulate a dropped connection. */
  dropConnections(): void {
    for (const ws of [...this.sockets]) {
      this.stats.dropsInjected++;
      ws.data.closed = true;
      try {
        ws.data.upstream?.close(1006, "Injected drop");
      } catch {
        // ignore
      }
      ws.close(1006, "Injected drop");
    }
    this.deliveryQueue.length = 0;
  }

  getStats(): LatencyShimStats {
    return { ...this.stats };
  }

  resetStats(): void {
    this.stats = {
      serverToClientBytes: 0,
      clientToServerBytes: 0,
      serverToClientFrames: 0,
      clientToServerFrames: 0,
      connections: this.stats.connections,
      dropsInjected: 0,
    };
  }

  stop(): void {
    this.dropConnections();
    if (this.pumpTimer) {
      clearInterval(this.pumpTimer);
      this.pumpTimer = null;
    }
    this.server.stop(true);
  }

  private oneWayDelayMs(): number {
    const base = this.config.rttMs / 2;
    if (base <= 0) return 0;
    const j = this.config.jitterFraction;
    if (j <= 0) return base;
    const factor = 1 + (this.rng() * 2 - 1) * j;
    return Math.max(0, base * factor);
  }

  private ensurePumpRunning(): void {
    if (this.pumpTimer !== null) return;
    // 1ms deadline pump avoids macOS 10% kernel timer coalescing (+10ms per 100ms setTimeout)
    // and minimizes artificial quantization slack while strictly honoring deliverAt (never early).
    this.pumpTimer = setInterval(() => this.drainDeliveryQueue(), 1);
  }

  private drainDeliveryQueue(): void {
    const now = performance.now();
    let writeIdx = 0;
    for (let i = 0; i < this.deliveryQueue.length; i++) {
      const item = this.deliveryQueue[i]!;
      if (item.ws.data.closed) continue;
      if (now < item.deliverAt) {
        this.deliveryQueue[writeIdx++] = item;
        continue;
      }
      if (item.direction === "c2s") {
        if (item.ws.data.upstream?.readyState === WebSocket.OPEN) {
          item.ws.data.upstream.send(item.payload);
        }
      } else {
        item.ws.send(item.payload);
      }
    }
    this.deliveryQueue.length = writeIdx;
    if (writeIdx === 0 && this.pumpTimer !== null) {
      clearInterval(this.pumpTimer);
      this.pumpTimer = null;
    }
  }

  private scheduleClientToServer(
    ws: ServerWebSocket<ProxySocketData>,
    payload: string | Uint8Array<ArrayBuffer>,
  ): void {
    const data = ws.data;
    const now = performance.now();
    const delay = this.oneWayDelayMs();
    const targetAt = Math.max(now + delay, data.c2sNextDeliveryAt, this.stalledUntil);
    data.c2sNextDeliveryAt = targetAt;
    if (targetAt <= now && data.upstream?.readyState === WebSocket.OPEN) {
      data.upstream.send(payload);
      return;
    }
    this.deliveryQueue.push({ deliverAt: targetAt, ws, direction: "c2s", payload });
    this.ensurePumpRunning();
  }

  private scheduleServerToClient(
    ws: ServerWebSocket<ProxySocketData>,
    payload: string | Uint8Array<ArrayBuffer>,
  ): void {
    const data = ws.data;
    const now = performance.now();
    const delay = this.oneWayDelayMs();
    const targetAt = Math.max(now + delay, data.s2cNextDeliveryAt, this.stalledUntil);
    data.s2cNextDeliveryAt = targetAt;
    if (targetAt <= now && !data.closed) {
      ws.send(payload);
      return;
    }
    this.deliveryQueue.push({ deliverAt: targetAt, ws, direction: "s2c", payload });
    this.ensurePumpRunning();
  }
}
