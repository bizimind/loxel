/**
 * Puts distance between the app's windows and their server: a SOCKS proxy that holds every byte for
 * half the round trip each way, with jitter, and can cut the connections. Chromium sends the
 * windows' requests and WebSockets through it (`chromiumSwitches`), so the app itself is unchanged.
 */
import { connect, createServer, type Server, type Socket } from "node:net";

export interface LinkConditions {
  /** Added round trip in milliseconds, half of it each way. */
  rttMs: number;
  /** How far each delay strays from its mean, as a fraction of it. */
  jitter: number;
}

/**
 * How late a timer can be. The last of a wait is watched instead, or the link would be some
 * milliseconds longer than it says. Nothing goes out early.
 */
const TIMER_SLACK_MS = 4;

/** Forwards bytes in order, each chunk held for the one-way delay current when it came. */
class DelayLine {
  private readonly queue: { data: Buffer; readyAt: number }[] = [];
  private isWaiting = false;
  /** How long the first chunk was held. */
  firstHoldMs: number | null = null;

  constructor(
    private readonly to: Socket,
    private readonly conditions: () => LinkConditions,
  ) {}

  push(data: Buffer): void {
    const { rttMs, jitter } = this.conditions();
    const delay = (rttMs / 2) * (1 + (Math.random() * 2 - 1) * jitter);
    const now = performance.now();
    // TCP delivers in order: a late chunk holds the ones behind it.
    const readyAt = Math.max(this.queue.at(-1)?.readyAt ?? 0, now + delay);
    this.firstHoldMs ??= readyAt - now;
    this.queue.push({ data, readyAt });
    if (!this.isWaiting) this.forward();
  }

  /** Pass on what was held for long enough. One timer, since several could fire out of order. */
  private forward(): void {
    this.isWaiting = false;
    for (let next = this.queue[0]; next; next = this.queue[0]) {
      const wait = next.readyAt - performance.now();
      if (wait > 0) {
        this.isWaiting = true;
        if (wait > TIMER_SLACK_MS) setTimeout(() => this.forward(), wait - TIMER_SLACK_MS);
        else setImmediate(() => this.forward());
        return;
      }
      this.queue.shift();
      if (!this.to.destroyed) this.to.write(next.data);
    }
  }
}

export class LatencyProxy {
  conditions: LinkConditions = { rttMs: 0, jitter: 0 };
  private readonly links = new Set<{ client: Socket; server: Socket }>();
  /** Bytes sent to the windows. */
  bytesDown = 0;
  /** The way there and back of the last connection for screens. */
  private screensLink: { up: DelayLine; down: DelayLine } | null = null;

  private constructor(private readonly listener: Server) {}

  static async start(): Promise<LatencyProxy> {
    const listener = createServer();
    const proxy = new LatencyProxy(listener);
    listener.on("connection", (client) => proxy.accept(client));
    await new Promise<void>((resolve) => {
      listener.listen(0, "127.0.0.1", resolve);
    });
    return proxy;
  }

  get chromiumSwitches(): string[] {
    const address = this.listener.address();
    if (address === null || typeof address === "string") throw new Error("Not listening");
    return [
      `--proxy-server=socks5://127.0.0.1:${address.port}`,
      // Chromium leaves loopback addresses out of a proxy unless told not to.
      "--proxy-bypass-list=<-loopback>",
    ];
  }

  /** How long the link held the request for screens last made, and the answer's first bytes. */
  get screensHandshakeMs(): number {
    const { up, down } = this.screensLink ?? {};
    return (up?.firstHoldMs ?? 0) + (down?.firstHoldMs ?? 0);
  }

  /** Cut every connection, as a network change does. */
  cut(): void {
    for (const { client, server } of this.links) {
      client.destroy();
      server.destroy();
    }
  }

  stop(): void {
    this.cut();
    this.listener.close();
  }

  private accept(client: Socket): void {
    client.setNoDelay(true);
    client.on("error", () => client.destroy());
    client.once("data", () => {
      client.write(Buffer.from([5, 0]));
      client.once("data", (request) => this.open(client, request));
    });
  }

  private open(client: Socket, request: Buffer): void {
    // Chromium names every host as a domain, addresses included.
    const host = request.toString("latin1", 5, 5 + (request[4] ?? 0));
    const port = request.readUInt16BE(request.length - 2);
    if (host !== "127.0.0.1") {
      // Only the app's own server is reachable.
      client.end(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
      return;
    }
    const server = connect(port, "127.0.0.1");
    server.setNoDelay(true);
    const link = { client, server };
    const up = new DelayLine(server, () => this.conditions);
    const down = new DelayLine(client, () => this.conditions);
    server.on("connect", () => {
      this.links.add(link);
      client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      client.on("data", (data) => {
        if (up.firstHoldMs === null && data.includes("/ws/screens"))
          this.screensLink = { up, down };
        up.push(data);
      });
      server.on("data", (data) => {
        this.bytesDown += data.length;
        down.push(data);
      });
    });
    const close = () => {
      this.links.delete(link);
      client.destroy();
      server.destroy();
    };
    for (const socket of [client, server]) {
      socket.on("error", close);
      socket.on("close", close);
    }
  }
}
