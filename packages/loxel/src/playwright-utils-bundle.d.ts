/**
 * The part of playwright-core's exported `lib/utilsBundle` Loxel uses: the `ws` WebSocket server it
 * bundles, for the browser control endpoint (`electron/browser-control-endpoint.ts`), so Loxel
 * takes no WebSocket library of its own, and its client, for that endpoint's tests. The subpath
 * ships no types; these follow `ws`'s.
 */
declare module "playwright-core/lib/utilsBundle" {
  import type { IncomingMessage } from "node:http";
  import type { Duplex } from "node:stream";

  interface BundledWebSocket {
    readonly readyState: number;
    readonly OPEN: number;
    send(data: string): void;
    close(code?: number): void;
    terminate(): void;
    on(event: "message", listener: (data: Buffer, isBinary: boolean) => void): this;
    on(event: "close", listener: () => void): this;
    on(event: "error", listener: (error: Error) => void): this;
  }

  class BundledWebSocketServer {
    constructor(options: { noServer: true; maxPayload?: number });
    readonly clients: Set<BundledWebSocket>;
    handleUpgrade(
      request: IncomingMessage,
      socket: Duplex,
      head: Buffer,
      callback: (socket: BundledWebSocket) => void,
    ): void;
  }

  class BundledWebSocketClient implements BundledWebSocket {
    constructor(url: string, options?: { headers?: Record<string, string> });
    readonly readyState: number;
    readonly OPEN: number;
    send(data: string): void;
    close(code?: number): void;
    terminate(): void;
    on(event: "message", listener: (data: Buffer, isBinary: boolean) => void): this;
    on(event: "close", listener: () => void): this;
    on(event: "error", listener: (error: Error) => void): this;
    once(event: "open", listener: () => void): this;
    once(event: "message", listener: (data: Buffer) => void): this;
    once(event: "error", listener: (error: Error) => void): this;
    once(
      event: "unexpected-response",
      listener: (request: unknown, response: IncomingMessage) => void,
    ): this;
  }

  export const wsServer: typeof BundledWebSocketServer;
  export const ws: typeof BundledWebSocketClient;
}
