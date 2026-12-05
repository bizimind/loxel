/**
 * `loxel browser <command>`: Loxel's own commands for driving a browser tab a terminal controls,
 * run by the Electron main process with Playwright on the grant (`electron/browser-use.ts`). The CLI
 * posts each command to the grant's endpoint (`<http endpoint>loxel/command`) and prints the answer.
 * See docs/BROWSER_CONTROL_SPEC.md#loxel-browser.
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
  goto: { args: "<url>", help: "Load a URL in the tab" },
  back: { args: "", help: "Go back in the tab's history" },
  forward: { args: "", help: "Go forward in the tab's history" },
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
  tabs: { args: "", help: "List the tabs this terminal controls" },
  tab: { args: "<index>", help: "Make another controlled tab the current one" },
  "new-tab": { args: "[<url>]", help: "Open a new tab next to the current one and switch to it" },
  "close-tab": { args: "", help: "Close the current tab" },
  stop: { args: "", help: "End this terminal's control of its tabs" },
} as const;

export type BrowserUseCommand = keyof typeof BROWSER_USE_COMMANDS;

export const browserUseCommandSchema = z.enum(
  Object.keys(BROWSER_USE_COMMANDS) as [BrowserUseCommand, ...BrowserUseCommand[]],
);

/** The CLI's request: a command and its arguments as typed; `full` is screenshot's `--full`. */
export const browserUseRequestSchema = z.object({
  command: browserUseCommandSchema,
  args: z.array(z.string().max(100_000)).max(50),
  full: z.boolean().optional(),
});
export type BrowserUseRequest = z.infer<typeof browserUseRequestSchema>;

/** The answer: text to print, and for a screenshot the PNG (base64), which the CLI saves. */
export const browserUseReplySchema = z.object({ output: z.string(), png: z.string().optional() });
export type BrowserUseReply = z.infer<typeof browserUseReplySchema>;

/** The endpoint path, after the grant's HTTP endpoint, that takes commands. */
export const BROWSER_USE_PATH = "loxel/command";
