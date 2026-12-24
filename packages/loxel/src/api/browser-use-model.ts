/**
 * `loxel browser-use <page> <command>`: Loxel's own commands for driving a controlled page, run by
 * the Electron main process (`electron/browser-control.ts`, with Playwright in
 * `electron/browser-use.ts`). The CLI posts each command to the page's address
 * (`browser-page-id.ts`) and prints the answer. See docs/BROWSER_CONTROL_SPEC.md#loxel-browser-use.
 */
import { z } from "zod";

/** Each command, its arguments as the usage shows them, and what it does. */
export const BROWSER_USE_COMMANDS = {
  snapshot: {
    args: "",
    help: "Print the page's accessibility tree, with refs (e12) for its elements",
  },
  click: { args: "<ref>", help: "Click an element" },
  dblclick: { args: "<ref>", help: "Double-click an element" },
  hover: { args: "<ref>", help: "Hover over an element" },
  fill: { args: "<ref> <text>", help: "Replace a text field's value" },
  type: { args: "<text>", help: "Type text into the focused element, key by key" },
  press: { args: "<key>", help: "Press a key or chord (Enter, Control+A, ArrowDown)" },
  select: { args: "<ref> <value>...", help: "Choose options of a select element" },
  check: { args: "<ref>", help: "Check a checkbox or radio button" },
  uncheck: { args: "<ref>", help: "Uncheck a checkbox" },
  goto: { args: "<url>", help: "Load a URL in the page" },
  back: { args: "", help: "Go back in the page's history" },
  forward: { args: "", help: "Go forward in the page's history" },
  reload: { args: "", help: "Reload the page" },
  wait: {
    args: "<text | seconds>",
    help: "Wait until text shows on the page, or for some seconds",
  },
  screenshot: {
    args: "[--full] [<file>]",
    help: "Save a PNG of the page (default: a temporary file)",
  },
  eval: {
    args: "<expression>",
    help: "Evaluate JavaScript in the page and print the result as JSON",
  },
  console: { args: "", help: "Print the console messages since the last call" },
  network: { args: "", help: "Print the requests since the last call" },
  pages: { args: "", help: "List this page and the pages it opened, with their ids" },
  "new-tab": { args: "[<url>]", help: "Open a page in a new tab next to this one; print its id" },
  close: { args: "", help: "Close the page's tab" },
  endpoint: {
    args: "[--ws]",
    help: "Print a CDP endpoint for your own tool, for this page and the pages it opened",
  },
  stop: { args: "", help: "End the control of this page" },
} as const;

export type BrowserUseCommand = keyof typeof BROWSER_USE_COMMANDS;

export const browserUseCommandSchema = z.enum(
  Object.keys(BROWSER_USE_COMMANDS) as [BrowserUseCommand, ...BrowserUseCommand[]],
);

/**
 * The CLI's request: a command and its arguments as typed; `full` is screenshot's `--full`, `ws`
 * endpoint's `--ws`.
 */
export const browserUseRequestSchema = z.object({
  command: browserUseCommandSchema,
  args: z.array(z.string().max(100_000)).max(50),
  full: z.boolean().optional(),
  ws: z.boolean().optional(),
});
export type BrowserUseRequest = z.infer<typeof browserUseRequestSchema>;

/** The answer: text to print, and for a screenshot the PNG (base64), which the CLI saves. */
export const browserUseReplySchema = z.object({ output: z.string(), png: z.string().optional() });
export type BrowserUseReply = z.infer<typeof browserUseReplySchema>;
