import { afterEach, describe, expect, test } from "bun:test";

import { DEFAULT_FONT_SETTINGS } from "@/lib/font-settings";
import { DEFAULT_MARKDOWN_OUTPUT_SETTINGS } from "@/lib/formatting-model";
import { DEFAULT_THEME_SETTINGS, type LoxelTheme } from "@/lib/loxel-theme";
import { classifySchemaGlob } from "@/lib/schema-glob";

import {
  BUILTIN_SCHEMA_DEFAULTS,
  DEFAULT_BACKGROUND_TABS,
  DEFAULT_EDITOR_SETTINGS,
  type EditorSettings,
  getEffectiveLayoutConfig,
  type IndentationInputs,
  type ResolvedIndentation,
  resolveIndentation,
  type SettingsState,
  useSettingsStore,
  withValidSettings,
} from "./settings-store";

function settings(overrides: EditorSettings["overrides"] = []): EditorSettings {
  return { ...DEFAULT_EDITOR_SETTINGS, overrides };
}

/** The resolved indentation alone. */
function indentation(
  editor: EditorSettings,
  filePath: string,
  inputs: IndentationInputs,
): ResolvedIndentation {
  return resolveIndentation(editor, filePath, inputs).indentation;
}

describe("resolveIndentation", () => {
  test("uses the global default for languages without a built-in default", () => {
    expect(indentation(settings(), "/repo/src/app.ts", { language: "typescript" })).toEqual({
      tabSize: 2,
      insertSpaces: true,
      indentSize: 2,
    });
    expect(indentation(settings(), "/repo/notes", { language: null })).toEqual({
      tabSize: 2,
      insertSpaces: true,
      indentSize: 2,
    });
  });

  test("uses built-in language defaults over the global default", () => {
    expect(indentation(settings(), "/repo/app.py", { language: "python" })).toEqual({
      tabSize: 4,
      insertSpaces: true,
      indentSize: 4,
    });
    expect(indentation(settings(), "/repo/main.go", { language: "go" })).toEqual({
      tabSize: 4,
      insertSpaces: false,
      indentSize: 4,
    });
    expect(indentation(settings(), "/repo/go.mod", { language: "go.mod" })).toEqual({
      tabSize: 4,
      insertSpaces: false,
      indentSize: 4,
    });
    expect(indentation(settings(), "/repo/go.work", { language: "go.work" })).toEqual({
      tabSize: 4,
      insertSpaces: false,
      indentSize: 4,
    });
    expect(indentation(settings(), "/repo/lib.rs", { language: "rust" })).toEqual({
      tabSize: 4,
      insertSpaces: true,
      indentSize: 4,
    });
  });

  test.each([
    ["/repo/Program.cs", "csharp"],
    ["/repo/Main.kt", "kotlin"],
    ["/repo/index.php", "php"],
    ["/repo/justfile", "just"],
  ])("indents %s with 4 spaces", (path, language) => {
    expect(indentation(settings(), path, { language })).toEqual({
      tabSize: 4,
      insertSpaces: true,
      indentSize: 4,
    });
  });

  test("indents Makefiles with tabs even when the content is mostly indented with spaces", () => {
    const resolution = resolveIndentation(settings(), "/repo/Makefile", {
      language: "make",
      detected: { insertSpaces: true, tabSize: 4, indentSize: 4 },
    });
    expect(resolution.indentation).toEqual({ tabSize: 4, insertSpaces: false, indentSize: 4 });
    expect(resolution.sources.insertSpaces).toBe("language");

    // A project or user that sets another style explicitly still wins.
    expect(
      indentation(settings(), "/repo/Makefile", {
        language: "make",
        editorConfig: { indentStyle: "space" },
      }).insertSpaces,
    ).toBe(true);
    const editor = settings([{ id: "1", extension: "mk", tabSize: 2, insertSpaces: true }]);
    expect(indentation(editor, "/repo/rules.mk", { language: "make" }).insertSpaces).toBe(true);
  });

  test("keys built-in defaults by resolved language, not extension", () => {
    // An extensionless script resolved as Python by its shebang.
    expect(indentation(settings(), "/repo/bin/manage", { language: "python" }).tabSize).toBe(4);
    // A .py file the user associated with another language.
    expect(indentation(settings(), "/repo/template.py", { language: "plaintext" }).tabSize).toBe(2);
  });

  test("a per-extension override wins over the built-in default, case-insensitively", () => {
    const editor = settings([{ id: "1", extension: "PY", tabSize: 2, insertSpaces: false }]);
    expect(indentation(editor, "/repo/App.Py", { language: "python" })).toEqual({
      tabSize: 2,
      insertSpaces: false,
      indentSize: 2,
    });
    // Overrides match the last extension only.
    expect(indentation(editor, "/repo/types.pyi", { language: "python" }).tabSize).toBe(4);
  });

  test("ignores dots in directory names and trailing dots", () => {
    const editor = settings([{ id: "1", extension: "d", tabSize: 8, insertSpaces: true }]);
    expect(indentation(editor, "/repo/conf.d/Makefile", { language: null }).tabSize).toBe(2);
    expect(indentation(editor, "/repo/file.", { language: null }).tabSize).toBe(2);
  });

  test(".editorconfig properties win over built-in and global defaults, one by one", () => {
    expect(
      indentation(settings(), "/repo/app.py", {
        language: "python",
        editorConfig: { indentStyle: "tab" },
      }),
    ).toEqual({ tabSize: 4, insertSpaces: false, indentSize: 4 });
    expect(
      indentation(settings(), "/repo/main.go", {
        language: "go",
        editorConfig: { indentSize: 2, tabWidth: 2 },
      }),
    ).toEqual({ tabSize: 2, insertSpaces: false, indentSize: 2 });
    expect(
      indentation(settings(), "/repo/app.ts", {
        language: "typescript",
        editorConfig: { indentStyle: "space", indentSize: 4, tabWidth: 8 },
      }),
    ).toEqual({ tabSize: 8, insertSpaces: true, indentSize: 4 });
    // tab_width alone is a tab's display width; the indent size stays the language default.
    expect(
      indentation(settings(), "/repo/app.ts", {
        language: "typescript",
        editorConfig: { indentStyle: "space", tabWidth: 4 },
      }),
    ).toEqual({ tabSize: 4, insertSpaces: true, indentSize: 2 });
    // Save-only properties leave indentation alone.
    expect(
      indentation(settings(), "/repo/app.ts", {
        language: "typescript",
        editorConfig: { insertFinalNewline: true },
      }),
    ).toEqual({ tabSize: 2, insertSpaces: true, indentSize: 2 });
  });

  test(".editorconfig wins over a per-extension override, which fills what it leaves out", () => {
    const editor = settings([{ id: "1", extension: "py", tabSize: 2, insertSpaces: true }]);
    const full = resolveIndentation(editor, "/repo/app.py", {
      language: "python",
      editorConfig: { indentStyle: "tab", indentSize: 8, tabWidth: 8 },
    });
    expect(full.indentation).toEqual({ tabSize: 8, insertSpaces: false, indentSize: 8 });
    expect(full.override?.extension).toBe("py");
    expect(full.sources).toEqual({
      insertSpaces: "editorconfig",
      tabSize: "editorconfig",
      indentSize: "editorconfig",
    });

    const partial = resolveIndentation(editor, "/repo/app.py", {
      language: "python",
      editorConfig: { indentStyle: "tab" },
    });
    expect(partial.indentation).toEqual({ tabSize: 2, insertSpaces: false, indentSize: 2 });
    expect(partial.sources).toEqual({
      insertSpaces: "editorconfig",
      tabSize: "override",
      indentSize: "override",
    });
  });

  test("detected indentation applies below .editorconfig and overrides, above defaults", () => {
    const fourSpaces = { insertSpaces: true, tabSize: 4, indentSize: 4 };
    const detected = resolveIndentation(settings(), "/repo/app.ts", {
      language: "typescript",
      detected: fourSpaces,
    });
    expect(detected.indentation).toEqual(fourSpaces);
    expect(detected.sources.indentSize).toBe("detected");

    // Tabs detected: the size, which content cannot tell, comes from the language default.
    expect(
      resolveIndentation(settings(), "/repo/main.py", {
        language: "python",
        detected: { insertSpaces: false },
      }).sources,
    ).toEqual({ insertSpaces: "detected", tabSize: "language", indentSize: "language" });

    expect(
      indentation(settings(), "/repo/app.ts", {
        language: "typescript",
        editorConfig: { indentStyle: "tab" },
        detected: fourSpaces,
      }),
    ).toEqual({ tabSize: 4, insertSpaces: false, indentSize: 4 });

    const editor = settings([{ id: "1", extension: "ts", tabSize: 2, insertSpaces: true }]);
    expect(
      indentation(editor, "/repo/app.ts", { language: "typescript", detected: fourSpaces }),
    ).toEqual({ tabSize: 2, insertSpaces: true, indentSize: 2 });
  });

  test("a choice made for the file wins over everything", () => {
    const editor = settings([{ id: "1", extension: "ts", tabSize: 8, insertSpaces: true }]);
    const resolution = resolveIndentation(editor, "/repo/app.ts", {
      language: "typescript",
      editorConfig: { indentStyle: "space", indentSize: 4, tabWidth: 4 },
      detected: { insertSpaces: true, tabSize: 2, indentSize: 2 },
      fileChoice: { insertSpaces: false },
    });
    expect(resolution.indentation).toEqual({ tabSize: 4, insertSpaces: false, indentSize: 4 });
    expect(resolution.sources.insertSpaces).toBe("file");
  });

  test("reports no override when none matches", () => {
    expect(resolveIndentation(settings(), "/repo/app.ts", { language: null }).override).toBeNull();
  });
});

describe("BUILTIN_SCHEMA_DEFAULTS", () => {
  test("only uses the schema host the privacy policy names", () => {
    for (const { url } of BUILTIN_SCHEMA_DEFAULTS) {
      expect(new URL(url).host).toBe("json.schemastore.org");
    }
  });

  test.each([
    ["**/jsconfig.json", { json: true, yaml: false, toml: false }],
    ["**/lerna.json", { json: true, yaml: false, toml: false }],
    ["**/pnpm-workspace.yaml", { json: false, yaml: true, toml: false }],
    // Monaco's JSON worker cannot load the sibling file this schema refers to.
    ["**/.eslintrc.{yml,yaml}", { json: false, yaml: true, toml: false }],
    // Without a final extension a glob reaches every language, covering the YAML form.
    ["**/.prettierrc{,.json,.yml,.yaml}", { json: true, yaml: true, toml: true }],
    ["**/.lintstagedrc{,.json,.yml,.yaml}", { json: true, yaml: true, toml: true }],
    ["**/{.babelrc,.babelrc.json,babel.config.json}", { json: true, yaml: true, toml: true }],
  ])("%s is built in and routes to its languages", (glob, languages) => {
    expect(BUILTIN_SCHEMA_DEFAULTS.some((schema) => schema.glob === glob)).toBe(true);
    expect(classifySchemaGlob(glob)).toEqual(languages);
  });
});

describe("loading a stored row", () => {
  const { storage } = useSettingsStore.persist.getOptions();
  const reset = () => useSettingsStore.setState(useSettingsStore.getInitialState(), true);

  afterEach(() => {
    useSettingsStore.persist.setOptions({ storage });
    reset();
  });

  /** The settings a new window has after loading `row`, saved by a store of `version`. */
  async function load(row: Record<string, unknown>, version = 18): Promise<SettingsState> {
    useSettingsStore.persist.setOptions({
      storage: {
        getItem: () => ({ state: row as unknown as SettingsState, version }),
        setItem: () => {},
        removeItem: () => {},
      },
    });
    reset();
    await useSettingsStore.persist.rehydrate();
    return useSettingsStore.getState();
  }

  test("a row lacking nested fields gets their defaults and keeps the user's values", async () => {
    const loaded = await load({
      autoCheckForUpdates: false,
      terminal: { scrollbackLines: 123, notificationSequences: { osc9: false } },
      editor: { indentation: { tabSize: 8 }, inlayHints: "off" },
      fonts: { prose: { family: "Georgia", size: 17 } },
    });
    const defaults = useSettingsStore.getInitialState();

    expect(loaded.autoCheckForUpdates).toBe(false);
    expect(loaded.terminal).toEqual({
      ...defaults.terminal,
      scrollbackLines: 123,
      notificationSequences: { ...defaults.terminal.notificationSequences, osc9: false },
    });
    expect(loaded.editor).toEqual({
      ...DEFAULT_EDITOR_SETTINGS,
      indentation: { tabSize: 8, insertSpaces: true },
      inlayHints: "off",
    });
    expect(loaded.fonts).toEqual({
      ...DEFAULT_FONT_SETTINGS,
      prose: { family: "Georgia", size: 17 },
    });
    expect(loaded.layout).toEqual(defaults.layout);
    expect(loaded.schemas).toEqual([]);
  });

  test("partly stored formatting settings are completed", async () => {
    const { editor } = await load({
      editor: { formatting: { enabled: false, markdownOutput: { bullet: "*" } } },
    });
    expect(editor.formatting).toEqual({
      ...DEFAULT_EDITOR_SETTINGS.formatting,
      enabled: false,
      markdownOutput: { ...DEFAULT_MARKDOWN_OUTPUT_SETTINGS, bullet: "*" },
    });
  });

  test("an object or a list stored as something else falls back to its default", async () => {
    const loaded = await load({ fonts: null, schemas: "none", editor: { overrides: {} } });
    expect(loaded.fonts).toEqual(DEFAULT_FONT_SETTINGS);
    expect(loaded.schemas).toEqual([]);
    expect(loaded.editor.overrides).toEqual([]);
  });

  test("a panel that no longer exists is dropped, and its zone opens with the next one", async () => {
    await load({
      layout: {
        zoneDefaults: {
          left: { size: 250, activePanel: "changes" },
          bottom: { size: 200, activePanel: "terminal" },
          right: { size: 300, activePanel: "forkTree" },
        },
        zonePanelOrder: {
          left: ["changes"],
          bottom: ["terminal"],
          right: ["forkTree", "comments", "logs"],
        },
      },
    });
    expect(getEffectiveLayoutConfig()).toEqual({
      zoneDefaults: {
        left: { size: 250, activePanel: "changes" },
        bottom: false,
        right: { size: 300, activePanel: "comments" },
      },
      zonePanelOrder: { left: ["changes"], bottom: [], right: ["comments", "logs"] },
    });
  });

  test("complete fields load as stored, whichever version saved the row", async () => {
    const row = {
      layout: {
        zoneDefaults: { left: { size: 250, activePanel: "changes" }, bottom: false, right: false },
        zonePanelOrder: { left: ["changes"], bottom: [], right: ["comments"] },
      },
      fonts: { ...DEFAULT_FONT_SETTINGS, terminal: { family: "Menlo", size: null } },
    };
    for (const version of [12, 18, 19]) {
      const loaded = await load(row, version);
      expect(loaded.layout).toBe(row.layout as SettingsState["layout"]);
      expect(loaded.fonts).toBe(row.fonts);
    }
  });
});

describe("updateFont", () => {
  test("updating one font keeps the others", () => {
    const { updateFont } = useSettingsStore.getState();
    updateFont("terminal", { family: "Menlo" });
    expect(useSettingsStore.getState().fonts).toEqual({
      ...DEFAULT_FONT_SETTINGS,
      terminal: { family: "Menlo", size: null },
    });
    useSettingsStore.setState({ fonts: structuredClone(DEFAULT_FONT_SETTINGS) });
  });
});

describe("updateMarkdownOutput", () => {
  test("merges partial updates", () => {
    const before = useSettingsStore.getState().editor.formatting.markdownOutput;
    useSettingsStore.getState().updateMarkdownOutput({ fence: "~" });
    const { markdownOutput } = useSettingsStore.getState().editor.formatting;
    expect(markdownOutput).toEqual({ ...before, fence: "~" });
    useSettingsStore.getState().updateMarkdownOutput(before);
  });
});

describe("color themes", () => {
  const harbor = {
    name: "Harbor Night",
    base: "dark" as const,
    colors: { "editor-surface": "#0f1a2b" },
    terminal: { red: "#e8676b" },
    syntax: { keyword: "#5fa8e8" },
  };
  const reset = () =>
    useSettingsStore.setState({ themes: structuredClone(DEFAULT_THEME_SETTINGS) });
  const themes = () => useSettingsStore.getState().themes;

  test("defaults to Loxel Light and Loxel Dark with no custom themes", () => {
    reset();
    expect(themes()).toEqual({ light: "loxel-light", dark: "loxel-dark", custom: [] });
  });

  test("an imported theme is used for its mode, and importing its name again replaces it", () => {
    reset();
    const id = useSettingsStore.getState().importTheme(harbor);
    expect(themes()).toEqual({ light: "loxel-light", dark: id, custom: [{ id, ...harbor }] });
    const recolored = { ...harbor, colors: { "editor-surface": "#000000" } };
    expect(useSettingsStore.getState().importTheme(recolored)).toBe(id);
    expect(themes().custom).toEqual([{ id, ...recolored }]);
    reset();
  });

  test("a theme named like a built-in is told apart from it", () => {
    reset();
    useSettingsStore.getState().importTheme({ ...harbor, name: "Loxel Dark" });
    expect(themes().custom[0]?.name).toBe("Loxel Dark (imported)");
    reset();
  });

  test("duplicating copies the colors under a new name and uses the copy", () => {
    reset();
    const store = useSettingsStore.getState();
    const first = store.duplicateTheme("loxel-light")!;
    const second = store.duplicateTheme("loxel-light")!;
    const copies = themes().custom;
    expect(copies.map((t) => [t.id, t.name, t.base])).toEqual([
      [first, "Loxel Light copy", "light"],
      [second, "Loxel Light copy 2", "light"],
    ]);
    expect(themes().light).toBe(second);
    expect(store.duplicateTheme("nothing")).toBeNull();
    reset();
  });

  test("updates change custom themes only", () => {
    reset();
    const store = useSettingsStore.getState();
    const id = store.importTheme(harbor);
    store.updateTheme(id, { name: "Harbor", syntax: {} });
    store.updateTheme("loxel-dark", { name: "Changed" });
    expect(themes().custom).toEqual([{ ...harbor, id, name: "Harbor", syntax: {} } as LoxelTheme]);
    reset();
  });

  test("removing a theme puts a mode using it back on its built-in", () => {
    reset();
    const store = useSettingsStore.getState();
    const dark = store.importTheme(harbor);
    const light = store.duplicateTheme("loxel-light")!;
    store.removeTheme(dark);
    expect(themes()).toEqual({ light, dark: "loxel-dark", custom: [themes().custom[0]!] });
    reset();
  });

  test("stored themes are checked on load", () => {
    const merge = useSettingsStore.persist.getOptions().merge!;
    const stored = {
      light: "loxel-light",
      dark: "custom:1",
      custom: [
        { id: "custom:1", ...harbor, colors: { "editor-surface": "red; } body { x" } },
        { id: "loxel-dark", ...harbor },
      ],
    };
    const merged = merge({ themes: stored }, useSettingsStore.getState());
    expect(merged.themes).toEqual({
      light: "loxel-light",
      dark: "custom:1",
      custom: [{ id: "custom:1", ...harbor, colors: {} }],
    });
  });
});

describe("withValidSettings: terminal bidirectional text", () => {
  const bidiText = (terminal: Record<string, unknown>) =>
    withValidSettings({ terminal }).terminal.bidiText;

  test("is off for a row from before the setting, or a value that is not true", () => {
    expect(bidiText({ scrollbackLines: 123 })).toBe(false);
    expect(bidiText({ bidiText: "yes" })).toBe(false);
  });

  test("keeps a stored choice", () => {
    expect(bidiText({ bidiText: true })).toBe(true);
    expect(bidiText({ bidiText: false })).toBe(false);
  });
});

describe("browser notification mutes", () => {
  const site = "https://chat.example";
  const backgroundTabs = DEFAULT_BACKGROUND_TABS;
  const noSiteAccess = { externalAppSites: {}, localNetworkSites: {} };
  const emptySites = {
    notificationSites: {},
    notificationMutes: {},
    mediaSites: {},
    ...noSiteAccess,
  };
  const reset = () => useSettingsStore.setState({ browser: { ...emptySites, backgroundTabs } });
  const browser = () => useSettingsStore.getState().browser;

  test("muting keeps the site's decision, and unmuting removes the mute", () => {
    reset();
    const store = useSettingsStore.getState();
    store.setNotificationSite(site, "allow");
    store.setNotificationMute(site, {});
    expect(browser()).toEqual({
      notificationSites: { [site]: "allow" },
      notificationMutes: { [site]: {} },
      mediaSites: {},
      ...noSiteAccess,
      backgroundTabs,
    });
    store.setNotificationMute(site, null);
    expect(browser().notificationMutes).toEqual({});
    reset();
  });

  test("forgetting a site drops its mute too, and a changed decision keeps it", () => {
    reset();
    const store = useSettingsStore.getState();
    store.setNotificationSite(site, "allow");
    store.setNotificationMute(site, {});
    store.setNotificationSite(site, "block");
    expect(browser().notificationMutes).toEqual({ [site]: {} });
    store.setNotificationSite(site, null);
    expect(browser()).toEqual({
      notificationSites: {},
      notificationMutes: {},
      mediaSites: {},
      ...noSiteAccess,
      backgroundTabs,
    });
    reset();
  });

  test("a site without a decision can't be muted", () => {
    reset();
    useSettingsStore.getState().setNotificationMute(site, {});
    expect(browser().notificationMutes).toEqual({});
  });

  test("a mute change prunes snoozes that have ended", () => {
    reset();
    useSettingsStore.setState({
      browser: {
        notificationSites: { [site]: "allow" },
        notificationMutes: { "https://old.example": { until: 1 } },
        mediaSites: {},
        ...noSiteAccess,
        backgroundTabs,
      },
    });
    useSettingsStore.getState().setNotificationMute(site, { until: Date.now() + 60_000 });
    expect(Object.keys(browser().notificationMutes)).toEqual([site]);
    reset();
  });

  test("stored mutes are checked on load, and rows from before mutes get none", () => {
    const merge = useSettingsStore.persist.getOptions().merge!;
    const current = useSettingsStore.getState();
    const stored = {
      notificationSites: { [site]: "allow" },
      notificationMutes: { [site]: { until: 5 }, "https://bad.example": { until: "soon" } },
    };
    expect(merge({ browser: stored }, current).browser).toEqual({
      notificationSites: { [site]: "allow" },
      notificationMutes: { [site]: { until: 5 } },
      mediaSites: {},
      ...noSiteAccess,
      backgroundTabs,
    });
    expect(merge({ browser: { notificationSites: {} } }, current).browser).toEqual({
      notificationSites: {},
      notificationMutes: {},
      mediaSites: {},
      ...noSiteAccess,
      backgroundTabs,
    });
  });

  test("site access decisions are checked on load, keeping only valid ones", () => {
    const merge = useSettingsStore.persist.getOptions().merge!;
    const current = useSettingsStore.getState();
    const stored = {
      notificationSites: {},
      externalAppSites: { "https://zoom.example": { zoommtg: "allow", vscode: "maybe" }, x: 1 },
      localNetworkSites: { "https://router.example": "block", "https://bad.example": true },
    };
    expect(merge({ browser: stored }, current).browser).toMatchObject({
      externalAppSites: { "https://zoom.example": { zoommtg: "allow" } },
      localNetworkSites: { "https://router.example": "block" },
    });
  });

  test("a site's app and local network decisions are saved and forgotten", () => {
    reset();
    const store = useSettingsStore.getState();
    store.setExternalAppSite(site, "zoommtg", "allow");
    store.setExternalAppSite(site, "mailto", "block");
    store.setLocalNetworkSite(site, "allow");
    expect(browser()).toMatchObject({
      externalAppSites: { [site]: { zoommtg: "allow", mailto: "block" } },
      localNetworkSites: { [site]: "allow" },
    });
    store.setExternalAppSite(site, "zoommtg", null);
    store.setExternalAppSite(site, "mailto", null);
    store.setLocalNetworkSite(site, null);
    expect(browser()).toMatchObject(noSiteAccess);
    reset();
  });

  test("the background tabs mode falls back to Balanced, replacing the count it succeeded", () => {
    const merge = useSettingsStore.persist.getOptions().merge!;
    const current = useSettingsStore.getState();
    const stored = (fields: object) =>
      merge({ browser: { notificationSites: {}, ...fields } }, current);
    expect(stored({ backgroundTabs: "save-memory" }).browser.backgroundTabs).toBe("save-memory");
    expect(stored({ backgroundTabs: "fast" }).browser.backgroundTabs).toBe("balanced");
    expect(stored({ backgroundPages: 10 }).browser).not.toHaveProperty("backgroundPages");
  });
});

describe("browser camera and microphone sites", () => {
  const site = "https://meet.example";
  const mediaSites = () => useSettingsStore.getState().browser.mediaSites;

  test("saves each device's decision, and forgetting the last one forgets the site", () => {
    const store = useSettingsStore.getState();
    store.setMediaSite(site, ["camera", "microphone"], "allow");
    store.setMediaSite(site, ["microphone"], "block");
    expect(mediaSites()).toEqual({ [site]: { camera: "allow", microphone: "block" } });
    store.setMediaSite(site, ["camera"], null);
    expect(mediaSites()).toEqual({ [site]: { microphone: "block" } });
    store.setMediaSite(site, ["camera", "microphone"], null);
    expect(mediaSites()).toEqual({});
  });

  test("stored decisions are checked on load", () => {
    const merge = useSettingsStore.persist.getOptions().merge!;
    const stored = {
      mediaSites: {
        [site]: { camera: "allow", microphone: "maybe" },
        "https://bad.example": "allow",
        "https://empty.example": { speaker: "allow" },
      },
    };
    const merged = merge({ browser: stored }, useSettingsStore.getState());
    expect(merged.browser.mediaSites).toEqual({ [site]: { camera: "allow" } });
  });
});
