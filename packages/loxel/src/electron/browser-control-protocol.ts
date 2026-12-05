/**
 * Messages between the Electron main process, which owns browser control grants and their CDP
 * endpoint (`browser-control.ts`), and the window renderer, which asks for control of its browser
 * panels, shows the approval bar and the control indicator, and opens tabs for controlled pages.
 * See docs/BROWSER_CONTROL_SPEC.md.
 */
import { z } from "zod";

/** The longest terminal label a request carries. */
export const MAX_TERMINAL_LABEL = 200;

/** Who asks: the terminal (by `LOXEL_TERMINAL_ID`, unverified) and how the prompt names it. */
export const browserControlTerminalSchema = z.object({
  id: z.string().min(1).max(100).optional(),
  /** The terminal's tab title, or a phrase for a program outside Loxel. */
  label: z.string().min(1).max(MAX_TERMINAL_LABEL),
});
export type BrowserControlTerminal = z.infer<typeof browserControlTerminalSchema>;

/**
 * Renderer → main (invoke): ask the user to grant `terminal` control of this webview's tab. Main
 * answers a `BrowserControlResult` (`api/browser-control-model.ts`).
 */
export const browserControlAskSchema = z.object({
  webContentsId: z.number().int(),
  terminal: browserControlTerminalSchema,
});
export type BrowserControlAsk = z.infer<typeof browserControlAskSchema>;

/**
 * Main → renderer: ask in the panel of webview `webContentsId`. `grant` asks for a new grant on
 * the tab's site; `site` asks to add the tab's new site to the grant that controls it (after a
 * navigation, or a tab the client opened on another site). `canAlwaysAllow` is false in an
 * incognito tab, which keeps no Always allow.
 */
export const browserControlPromptSchema = z.object({
  id: z.number().int(),
  webContentsId: z.number().int(),
  kind: z.enum(["grant", "site"]),
  terminalLabel: z.string(),
  /** The site asked about, as the bar shows it (`localhost`, `example.com`). */
  siteLabel: z.string(),
  canAlwaysAllow: z.boolean(),
});
export type BrowserControlPrompt = z.infer<typeof browserControlPromptSchema>;

/** The user's answer: this request only, this request and future ones for the site, or no. */
export const browserControlAnswerSchema = z.enum(["allow", "always", "deny"]);
export type BrowserControlPromptAnswer = z.infer<typeof browserControlAnswerSchema>;

/** Renderer → main: the answer to prompt `id`. */
export const browserControlRespondSchema = z.object({
  id: z.number().int(),
  answer: browserControlAnswerSchema,
});

/** Main → renderer: prompt `id` was withdrawn (answered elsewhere, timed out, the page left). */
export const browserControlWithdrawnSchema = z.object({
  id: z.number().int(),
  webContentsId: z.number().int(),
});

/**
 * Main → renderer: what the indicator of webview `webContentsId` shows; `control` is null once the
 * tab is no longer controlled. `paused`: the tab is on a site the grant doesn't cover.
 * `clientConnected`: a CDP client is connected to the grant. `refusedConnection`: a second client
 * was turned away, shown until dismissed.
 */
export const browserControlStateSchema = z.object({
  webContentsId: z.number().int(),
  control: z
    .object({
      terminalLabel: z.string(),
      paused: z.boolean(),
      clientConnected: z.boolean(),
      refusedConnection: z.boolean(),
    })
    .nullable(),
});
export type BrowserControlState = z.infer<typeof browserControlStateSchema>;

/**
 * Main → renderer: a controlled page's client asked for a new tab (`Target.createTarget`). The
 * panel of webview `fromWebContentsId` opens `url` next to itself in the background and reports the
 * new webview with `browserControlTabOpened` and this `requestId`.
 */
export const browserControlOpenTabSchema = z.object({
  requestId: z.number().int(),
  fromWebContentsId: z.number().int(),
  url: z.string(),
});
export type BrowserControlOpenTab = z.infer<typeof browserControlOpenTabSchema>;

/** Main → renderer: a controlled page's client closed its tab (`Target.closeTarget`): close the panel. */
export const browserControlCloseTabSchema = z.object({ webContentsId: z.number().int() });

/**
 * Renderer → main: a new browser panel's webview is ready. `requestId` answers a
 * `browserControlOpenTab`; `openerWebContentsId` names the panel whose page opened it (a link in a
 * new tab, `window.open` without features), so it can join the opener's grant.
 */
export const browserControlTabOpenedSchema = z.object({
  webContentsId: z.number().int(),
  requestId: z.number().int().optional(),
  openerWebContentsId: z.number().int().optional(),
});
export type BrowserControlTabOpened = z.infer<typeof browserControlTabOpenedSchema>;

/** Sites (`https://example.com`, `http://localhost`) the user always allows control on. */
export const browserControlSitesSchema = z.array(z.string().max(300)).max(1000);
