/** The renderer's WebSocket to one server (api/screen-protocol.ts), which it restores when it drops. */
import {
  addressWith,
  type ScreenClientMessage,
  type ScreenServerMessage,
  ScreenServerMessageSchema,
  type ScreenSubscription,
} from "@/api/screen-protocol";
import { reconnectDelay } from "@/api/ws-reconnect";

export interface ConnectionEvents {
  /** What to subscribe to with the connection itself, the most urgent first. */
  subscriptions(): ScreenSubscription[];
  /** The server listens, for the first time or again: it only knows the `declared` channels. */
  onOpen(declared: readonly ScreenSubscription[]): void;
  onBinary(message: Uint8Array): void;
  onMessage(message: ScreenServerMessage): void;
}

export class ScreensConnection {
  private socket: WebSocket | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private isClosed = false;

  constructor(
    private readonly url: string,
    private readonly events: ConnectionEvents,
  ) {
    this.connect();
  }

  get isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /** Dropped while the server does not listen: `onOpen` says everything again. */
  send(message: ScreenClientMessage): void {
    if (this.isOpen) this.socket!.send(JSON.stringify(message));
  }

  sendBinary(message: Uint8Array<ArrayBuffer>): void {
    if (this.isOpen) this.socket!.send(message);
  }

  /** Try again now rather than when the backoff says. */
  retryNow(): void {
    if (this.retryTimer === null) return;
    clearTimeout(this.retryTimer);
    this.connect();
  }

  close(): void {
    this.isClosed = true;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.socket?.close();
  }

  private connect(): void {
    this.retryTimer = null;
    const { url, included } = addressWith(this.url, this.events.subscriptions());
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    let isServing = false;
    socket.addEventListener("open", () => {
      this.events.onOpen(included);
    });
    socket.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      isServing = true;
      this.attempt = 0;
      if (data instanceof ArrayBuffer) this.events.onBinary(new Uint8Array(data));
      else if (typeof data === "string") {
        const message = ScreenServerMessageSchema.safeParse(JSON.parse(data));
        if (message.success) this.events.onMessage(message.data);
      }
    });
    socket.addEventListener("close", () => {
      if (this.isClosed) return;
      // The first try goes out at once: a dropped connection usually can be made again. Not after one
      // that brought nothing, as from a server that is shutting down.
      const delay = isServing ? 0 : reconnectDelay(this.attempt++);
      this.retryTimer = setTimeout(() => this.connect(), delay);
    });
  }
}
