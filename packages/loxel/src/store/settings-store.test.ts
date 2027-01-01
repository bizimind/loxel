import { describe, expect, test } from "bun:test";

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
  leftPanelOrder,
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

describe("settings migration", () => {
  const migrate = useSettingsStore.persist.getOptions().migrate;

  test("v13 editor settings get inlay hints on, and keep the rest", async () => {
    const editor = { indentation: { tabSize: 8, insertSpaces: false } };
    const migrated = (await migrate?.({ editor }, 13)) as SettingsState;
    expect(migrated.editor).toEqual({ ...editor, inlayHints: "on" } as EditorSettings);
  });

  test("a chosen inlay hints mode survives migration", async () => {
    const migrated = (await migrate?.({ editor: { inlayHints: "off" } }, 13)) as SettingsState;
    expect(migrated.editor.inlayHints).toBe("off");
  });

  test("v11 settings get the automatic update check turned on", async () => {
    const migrated = (await migrate?.({ terminal: {} }, 11)) as SettingsState;
    expect(migrated.autoCheckForUpdates).toBe(true);
  });

  test("keeps an existing opt-out", async () => {
    const migrated = (await migrate?.({ autoCheckForUpdates: false }, 11)) as SettingsState;
    expect(migrated.autoCheckForUpdates).toBe(false);
  });
});

describe("settings migration v13: the built-in coding agent is gone", () => {
  const migrate = useSettingsStore.persist.getOptions().migrate;

  const run = async (state: Record<string, unknown>, version = 12) =>
    (await migrate?.(state, version)) as unknown as Record<string, unknown>;

  test("drops the model library and the agent settings, and keeps the rest", async () => {
    const migrated = await run({
      models: [{ id: "1", modelId: "m", provider: "openrouter", apiKey: "enc:v1:abc" }],
      codingAgent: { baseModelId: "1", functionOverrides: {} },
      autoCheckForUpdates: false,
      terminal: { scrollbackLines: 123 },
    });
    expect(migrated).not.toHaveProperty("models");
    expect(migrated).not.toHaveProperty("codingAgent");
    expect(migrated.autoCheckForUpdates).toBe(false);
    expect(migrated.terminal).toEqual({ scrollbackLines: 123 });
  });

  test("takes the Fork Tree out of every zone", async () => {
    const migrated = await run({
      layout: {
        zoneDefaults: { left: false, bottom: false, right: false },
        zonePanelOrder: {
          left: ["changes", "forkTree"],
          bottom: ["git"],
          right: ["forkTree", "comments"],
        },
      },
    });
    expect(migrated.layout).toEqual({
      zoneDefaults: { left: false, bottom: false, right: false },
      zonePanelOrder: { left: ["changes"], bottom: ["git"], right: ["comments"] },
    });
  });

  test("a zone that opened with the Fork Tree opens with its next panel, or closed", async () => {
    const migrated = await run({
      layout: {
        zoneDefaults: {
          left: { activePanel: "changes", size: 250 },
          bottom: { activePanel: "forkTree", size: 200 },
          right: { activePanel: "forkTree", size: 300 },
        },
        zonePanelOrder: {
          left: ["changes"],
          bottom: ["forkTree"],
          right: ["forkTree", "comments", "logs"],
        },
      },
    });
    expect(migrated.layout).toEqual({
      zoneDefaults: {
        left: { activePanel: "changes", size: 250 },
        bottom: false,
        right: { activePanel: "comments", size: 300 },
      },
      zonePanelOrder: { left: ["changes"], bottom: [], right: ["comments", "logs"] },
    });
  });

  test("a row from the oldest versions comes out clean too", async () => {
    const migrated = await run(
      {
        codingAgent: { openrouterApiKey: "sk-plain", plannerModel: "m" },
        layout: {
          zoneDefaults: { left: false, bottom: false, right: false },
          zonePanelOrder: { left: [], bottom: ["terminal"], right: ["forkTree"] },
        },
      },
      1,
    );
    expect(migrated).not.toHaveProperty("models");
    expect(migrated).not.toHaveProperty("codingAgent");
    expect(migrated.layout).toEqual({
      zoneDefaults: { left: false, bottom: false, right: false },
      zonePanelOrder: { left: [], bottom: [], right: [] },
    });
    expect(migrated.autoCheckForUpdates).toBe(true);
  });

  test("tolerates a row without a layout", async () => {
    expect(await run({ models: [] })).toEqual(expect.not.objectContaining({ models: [] }));
  });
});

describe("settings migration v16: font settings", () => {
  const migrate = useSettingsStore.persist.getOptions().migrate;

  test("adds the default fonts", async () => {
    const migrated = (await migrate?.({ autoCheckForUpdates: false }, 15)) as SettingsState;
    expect(migrated.fonts).toEqual(DEFAULT_FONT_SETTINGS);
  });

  test("chains after the older steps, and keeps fonts a row already has", async () => {
    const fromOld = (await migrate?.({ editor: {} }, 13)) as SettingsState;
    expect(fromOld.fonts).toEqual(DEFAULT_FONT_SETTINGS);
    expect(fromOld.editor.inlayHints).toBe("on");
    const fonts = { ...DEFAULT_FONT_SETTINGS, prose: { family: "Georgia", size: 17 } };
    const kept = (await migrate?.({ fonts }, 15)) as SettingsState;
    expect(kept.fonts).toEqual(fonts);
  });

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

describe("settings migration v17: markdown output markers", () => {
  const migrate = useSettingsStore.persist.getOptions().migrate;

  test("v16 formatting settings get the markdownOutput defaults, and keep the rest", async () => {
    const formatting = { enabled: true, formatOnAutoSave: false, autoDetect: true, overrides: [] };
    const migrated = (await migrate?.({ editor: { formatting } }, 16)) as SettingsState;
    expect(migrated.editor.formatting).toEqual({
      ...formatting,
      markdownOutput: DEFAULT_MARKDOWN_OUTPUT_SETTINGS,
    });
  });

  test("valid pre-existing markdownOutput values survive migration", async () => {
    const migrated = (await migrate?.(
      { editor: { formatting: { enabled: true, markdownOutput: { bullet: "*", setext: true } } } },
      16,
    )) as SettingsState;
    expect(migrated.editor.formatting.markdownOutput).toEqual({
      ...DEFAULT_MARKDOWN_OUTPUT_SETTINGS,
      bullet: "*",
      setext: true,
    });
  });

  test("a v7 row gets formatting including markdownOutput", async () => {
    const migrated = (await migrate?.(
      { editor: { indentation: { tabSize: 2, insertSpaces: true } } },
      7,
    )) as SettingsState;
    expect(migrated.editor.formatting.markdownOutput).toEqual(DEFAULT_MARKDOWN_OUTPUT_SETTINGS);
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

describe("withValidSettings: terminal GPU worker renderer", () => {
  const gpuSettings = (terminal: Record<string, unknown>) => {
    const parsed = withValidSettings({ terminal }).terminal;
    return { gpuRenderer: parsed.gpuRenderer, gpuForceWebGL2: parsed.gpuForceWebGL2 };
  };

  test("is off by default and ignores non-boolean values", () => {
    expect(gpuSettings({ scrollbackLines: 10000 })).toEqual({
      gpuRenderer: false,
      gpuForceWebGL2: false,
    });
    expect(gpuSettings({ gpuRenderer: "yes", gpuForceWebGL2: 1 })).toEqual({
      gpuRenderer: false,
      gpuForceWebGL2: false,
    });
  });

  test("keeps explicit boolean settings", () => {
    expect(gpuSettings({ gpuRenderer: true, gpuForceWebGL2: true })).toEqual({
      gpuRenderer: true,
      gpuForceWebGL2: true,
    });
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

describe("layout settings: the left side's panels", () => {
  const initial = structuredClone(useSettingsStore.getState().layout);
  /** Settings as stored, maybe from before the sides were fixed (a right side). */
  const withLayout = (layout: unknown) =>
    useSettingsStore.setState({ layout: layout as SettingsState["layout"] });
  const reset = () => useSettingsStore.setState({ layout: structuredClone(initial) });

  test("a panel saved on the right, or missing, follows the saved order in its default place", () => {
    withLayout({
      zoneDefaults: { left: false, right: { size: 320, activePanel: "comments" } },
      zonePanelOrder: { left: ["changes", "git", "nope"], right: ["comments"] },
    });
    expect(leftPanelOrder(useSettingsStore.getState().layout)).toEqual([
      "changes",
      "projectFiles",
      "comments",
    ]);
    reset();
  });

  test("a new worktree's left side opens with its saved panel, or the top one", () => {
    withLayout({
      zoneDefaults: { left: { size: 300, activePanel: "git" } },
      zonePanelOrder: { left: ["comments"] },
    });
    expect(getEffectiveLayoutConfig()).toEqual({
      leftPanels: ["comments", "projectFiles", "changes"],
      leftDefault: { size: 300, activePanel: "comments" },
    });
    reset();
  });

  test("moving a panel reorders the left side, its top panel the one opening by default", () => {
    withLayout({
      zoneDefaults: { left: { size: 300, activePanel: "projectFiles" } },
      zonePanelOrder: { left: ["projectFiles", "changes"], right: ["comments"] },
    });
    useSettingsStore.getState().movePanel("comments", 0);
    expect(useSettingsStore.getState().layout).toEqual({
      zoneDefaults: { left: { size: 300, activePanel: "comments" } },
      zonePanelOrder: { left: ["comments", "projectFiles", "changes"] },
    });
    reset();
  });
});
