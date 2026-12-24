import { describe, expect, test } from "bun:test";

import {
  OUTSIDE_LOXEL_LABEL,
  type TabCandidate,
  UNKNOWN_TERMINAL_LABEL,
  matchBrowserTab,
  terminalPhrase,
} from "./browser-control-names";

const tab = (id: string, changes: Partial<TabCandidate> = {}) => ({
  id,
  title: "Browser",
  url: "about:blank",
  active: false,
  shown: false,
  ...changes,
});

describe("matchBrowserTab", () => {
  test("matches a tab by its title or the URL it shows", () => {
    const tabs = [
      tab("docs", { title: "Docs", url: "https://example.com/docs" }),
      tab("app", { title: "My App", url: "http://localhost:3000/" }),
    ];
    expect(matchBrowserTab(tabs, "My App")?.id).toBe("app");
    expect(matchBrowserTab(tabs, " Docs ")?.id).toBe("docs");
    expect(matchBrowserTab(tabs, "https://example.com/docs")?.id).toBe("docs");
    // The same URL however it is written.
    expect(matchBrowserTab(tabs, "http://localhost:3000")?.id).toBe("app");
  });

  test("matches nothing else", () => {
    const tabs = [tab("docs", { title: "Docs", url: "https://example.com/docs" })];
    expect(matchBrowserTab(tabs, "docs")).toBeUndefined();
    expect(matchBrowserTab(tabs, "https://example.com/")).toBeUndefined();
    expect(matchBrowserTab([], "Docs")).toBeUndefined();
  });

  test("prefers the active tab, then one shown in its group, then the first", () => {
    const first = tab("first");
    const shown = tab("shown", { shown: true });
    const active = tab("active", { active: true, shown: true });
    expect(matchBrowserTab([first, shown, active], "Browser")?.id).toBe("active");
    expect(matchBrowserTab([first, shown], "Browser")?.id).toBe("shown");
    expect(matchBrowserTab([first, tab("second")], "Browser")?.id).toBe("first");
  });
});

describe("terminalPhrase", () => {
  test("quotes a terminal's title, and leaves Loxel's own phrases as they are", () => {
    expect(terminalPhrase("pnpm dev", true)).toBe('Terminal "pnpm dev"');
    expect(terminalPhrase("pnpm dev", false)).toBe('terminal "pnpm dev"');
    expect(terminalPhrase(OUTSIDE_LOXEL_LABEL, true)).toBe("A program outside Loxel");
    expect(terminalPhrase(OUTSIDE_LOXEL_LABEL, false)).toBe("a program outside Loxel");
    expect(terminalPhrase(UNKNOWN_TERMINAL_LABEL, true)).toBe("A terminal");
    expect(terminalPhrase(UNKNOWN_TERMINAL_LABEL, false)).toBe("a terminal");
  });
});
