import { TerminalRenderer } from "./renderer";
/** Entry point of the terminal renderer's worker. */
import type { FromRenderer, ToRenderer } from "./renderer-messages";

const scope = globalThis as unknown as {
  postMessage(message: FromRenderer): void;
  addEventListener(type: "message", listener: (event: MessageEvent<ToRenderer>) => void): void;
  /** For the benchmark, which looks into the worker through the debugger. */
  terminalRenderer: TerminalRenderer;
};

const renderer = new TerminalRenderer((message) => scope.postMessage(message));
scope.terminalRenderer = renderer;
scope.addEventListener("message", ({ data }) => {
  void renderer.receive(data).catch((error: unknown) => {
    const message = `The terminal renderer failed on ${data.type}: ${String(error)}`;
    scope.postMessage({ type: "log", level: "error", message });
  });
});
