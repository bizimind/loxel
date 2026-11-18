import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  type AgentTerminalPolicy,
  DEFAULT_AGENT_TERMINAL_POLICY,
  parseAgentTerminalPolicy,
} from "@/api/agent-terminal-model";
import type { EditorConfigProperties } from "@/api/editorconfig-model";
import { DEFAULT_SCROLLBACK_LINES } from "@/api/terminal-limits";
import { DEFAULT_NOTIFICATION_SEQUENCES, type NotificationSequences } from "@/api/ws-protocol";
import {
  type MediaDecision,
  type MediaDevice,
  type MediaSites,
  parseMediaSites,
  withMediaDecision,
} from "@/electron/browser-media-protocol";
import {
  type NotificationMute,
  type NotificationMutes,
  type NotificationSiteDecision,
  type NotificationSites,
  isMuteActive,
  parseNotificationMutes,
  parseNotificationSites,
} from "@/electron/browser-notification-protocol";
import {
  type ExternalAppSites,
  type LocalNetworkSites,
  type SiteDecision,
  parseExternalAppSites,
  parseLocalNetworkSites,
  withExternalAppDecision,
} from "@/electron/site-permission-protocol";
import { STORAGE_PREFIX } from "@/lib/env";
import { isRecord } from "@/lib/is-record";
import {
  allThemes,
  BUILTIN_THEMES,
  DEFAULT_THEME_SETTINGS,
  isBuiltinTheme,
  type LoxelTheme,
  parseThemeSettings,
  type ThemeBase,
  type ThemeSettings,
} from "@/lib/loxel-theme";
import { DEFAULT_WHEN_QUITTING, parseWhenQuitting, type WhenQuitting } from "@/lib/quit-terminals";
import type { SchemaFileMatch } from "@/lib/schema-glob";
import type { ParsedTheme } from "@/lib/theme-file";
import { parseThemePreference, type ThemePreference } from "@/lib/theme-preference";

import { opensAsPanel, useAppPanelsStore } from "./app-panels";
import type { PanelId } from "./panel-config";
import { ALLOWED_ZONES, SIDEBAR_PANELS, SIDEBAR_ZONES } from "./panel-config";
import { serverSettingsStorage } from "./server-storage";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SidebarPanelId = PanelId;
export type SidebarZone = "left" | "bottom" | "right";

/**
 * A stored or synced settings slice with the fields that need it checked: an unknown `theme`
 * (hand-edited, or from a newer version) falls back to the default, dark, and the color themes are
 * parsed (`parseThemeSettings`), since their colors are written into a stylesheet. The browser's
 * per-site decisions and mutes keep only valid entries, since the Electron main process enforces
 * them, and its background tabs mode falls back to its default when missing or unknown (the count
 * it replaced, `backgroundPages`, is dropped). The terminal's "When quitting Loxel" falls back to
 * its default when it is missing (a row from before it) or unknown, as main does with the value it
 * is sent, and so does "When an Agent Starts a Terminal", as the server does; bidirectional text is
 * on only when stored as true.
 */
export function withValidSettings<T extends object>(slice: T): T {
  const valid: Record<string, unknown> = { ...(slice as Record<string, unknown>) };
  if ("theme" in valid) valid.theme = parseThemePreference(valid.theme);
  if ("themes" in valid) valid.themes = parseThemeSettings(valid.themes);
  if (isRecord(valid.terminal)) {
    valid.terminal = {
      ...valid.terminal,
      whenQuitting: parseWhenQuitting(valid.terminal.whenQuitting),
      agentTerminals: parseAgentTerminalPolicy(valid.terminal.agentTerminals),
      bidiText: valid.terminal.bidiText === true,
    };
  }
  if ("browser" in valid) valid.browser = parseBrowserSettings(valid.browser);
  // Only fields already in the slice were replaced, each with a valid value of its type.
  return valid as T;
}

export interface TerminalSettings {
  /** Maximum number of lines kept in terminal scrollback history. */
  scrollbackLines: number;
  /** Which OSC notification sequences to detect. */
  notificationSequences: NotificationSequences;
  /** Activate the worktree's Python environment in new terminals. */
  activatePythonEnv: boolean;
  /** What Quit Loxel does to the terminals ("When quitting Loxel"). */
  whenQuitting: WhenQuitting;
  /** Draw right-to-left text (Hebrew, Arabic, ...) in display order. */
  bidiText: boolean;
  /** What a coding agent's `loxel terminal` does ("When an Agent Starts a Terminal"). */
  agentTerminals: AgentTerminalPolicy;
}

export const DEFAULT_TERMINAL_SCROLLBACK = DEFAULT_SCROLLBACK_LINES;

export interface BrowserSettings {
  /**
   * Whether each site (by origin) may show notifications from browser panels; sites not listed
   * ask. The Electron main process enforces these (see browser-notifications.ts).
   */
  notificationSites: NotificationSites;
  /**
   * Sites muted or snoozed from a notification's context menu: they keep their decision, but
   * main drops their notifications. Expired snoozes are pruned when a mute changes.
   */
  notificationMutes: NotificationMutes;
  /**
   * Whether each site (by origin) may use the camera and the microphone in browser panels; a
   * device not listed for a site asks. The Electron main process enforces these (see
   * browser-media.ts).
   */
  mediaSites: MediaSites;
  /**
   * Links to other apps (`zoommtg:`) each site (by origin) may open from browser panels, by the
   * link's scheme; a scheme not listed for a site asks. The Electron main process enforces these
   * (see browser-external-apps.ts).
   */
  externalAppSites: ExternalAppSites;
  /**
   * Whether each site (by origin) may reach this machine and the local network from browser
   * panels; sites not listed ask. The Electron main process enforces these (see
   * browser-local-network.ts).
   */
  localNetworkSites: LocalNetworkSites;
  /**
   * How much the browser pages of layouts not shown (other worktrees, or Home) may cost before
   * they are frozen or unloaded (see store/browser-page-budget.ts).
   */
  backgroundTabs: BackgroundTabsMode;
}

export const BACKGROUND_TABS_MODES = ["save-memory", "balanced", "keep-running"] as const;
export type BackgroundTabsMode = (typeof BACKGROUND_TABS_MODES)[number];
export const DEFAULT_BACKGROUND_TABS: BackgroundTabsMode = "balanced";

export function isBackgroundTabsMode(value: unknown): value is BackgroundTabsMode {
  return BACKGROUND_TABS_MODES.some((mode) => mode === value);
}

function parseBrowserSettings(value: unknown): BrowserSettings {
  const fields = isRecord(value) ? value : {};
  return {
    notificationSites: parseNotificationSites(fields.notificationSites),
    notificationMutes: parseNotificationMutes(fields.notificationMutes),
    mediaSites: parseMediaSites(fields.mediaSites),
    externalAppSites: parseExternalAppSites(fields.externalAppSites),
    localNetworkSites: parseLocalNetworkSites(fields.localNetworkSites),
    backgroundTabs: isBackgroundTabsMode(fields.backgroundTabs)
      ? fields.backgroundTabs
      : DEFAULT_BACKGROUND_TABS,
  };
}

// ---------------------------------------------------------------------------
// Editor / Indentation
// ---------------------------------------------------------------------------

export interface IndentationDefaults {
  tabSize: number;
  insertSpaces: boolean;
}

export interface IndentationOverride {
  id: string;
  /** File extension without leading dot, e.g. "go", "py", "rs". */
  extension: string;
  tabSize: number;
  insertSpaces: boolean;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

import type { FontKind, FontSettings } from "@/lib/font-settings";
import { DEFAULT_FONT_SETTINGS } from "@/lib/font-settings";
import type {
  FormatterOverride,
  FormattingSettings,
  MarkdownOutputSettings,
} from "@/lib/formatting-model";
import { DEFAULT_FORMATTING_SETTINGS, parseMarkdownOutputSettings } from "@/lib/formatting-model";

/** When an editor shows inlay hints; the values of Monaco's `inlayHints.enabled`. */
export type InlayHintsMode = "on" | "off" | "onUnlessPressed" | "offUnlessPressed";

export interface EditorSettings {
  indentation: IndentationDefaults;
  inlayHints: InlayHintsMode;
  overrides: IndentationOverride[];
  formatting: FormattingSettings;
}

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  indentation: { tabSize: 2, insertSpaces: true },
  // On, as in VS Code, and what every language server that emits hints has shown until now.
  inlayHints: "on",
  overrides: [],
  formatting: structuredClone(DEFAULT_FORMATTING_SETTINGS),
};

export interface BuiltinIndentation extends IndentationDefaults {
  /** The language's syntax requires this style, so it outranks detection from the content. */
  required?: boolean;
}

/**
 * Built-in indentation for languages whose convention, set by their formatter or official style
 * guide (for the C family, their main IDEs), differs from the global default, keyed by resolved
 * (highlighter) language ID. Languages whose common formatters disagree (Java, Swift, shell) are
 * left to the default.
 */
export const BUILTIN_LANGUAGE_INDENTATION: ReadonlyMap<string, BuiltinIndentation> = new Map([
  // The C family has no single style; 4 is the default of VS Code, CLion and Xcode.
  ["c", { tabSize: 4, insertSpaces: true }],
  ["cpp", { tabSize: 4, insertSpaces: true }],
  ["csharp", { tabSize: 4, insertSpaces: true }], // .NET coding conventions, dotnet format
  ["go", { tabSize: 4, insertSpaces: false }], // gofmt
  ["go.mod", { tabSize: 4, insertSpaces: false }], // go mod tidy
  ["go.work", { tabSize: 4, insertSpaces: false }], // go work use
  ["just", { tabSize: 4, insertSpaces: true }], // just --fmt
  ["kotlin", { tabSize: 4, insertSpaces: true }], // Kotlin coding conventions, ktlint
  // Recipe lines must start with a tab (`*** missing separator`), whatever the content suggests:
  // space-indented continuation lines can outnumber the recipes. 4 is only the tab's display width.
  ["make", { tabSize: 4, insertSpaces: false, required: true }],
  ["objective-c", { tabSize: 4, insertSpaces: true }],
  ["objective-cpp", { tabSize: 4, insertSpaces: true }],
  ["php", { tabSize: 4, insertSpaces: true }], // PSR-12 / PER Coding Style, PHP-CS-Fixer
  ["python", { tabSize: 4, insertSpaces: true }], // PEP 8, ruff, black
  ["razor", { tabSize: 4, insertSpaces: true }], // ASP.NET Core and Blazor templates
  ["rust", { tabSize: 4, insertSpaces: true }], // rustfmt
]);

/** Indentation for one file. `indentSize` differs from `tabSize` only when an `.editorconfig` sets them apart. */
export interface ResolvedIndentation extends IndentationDefaults {
  indentSize: number;
}

/** The indentation properties one source sets; the ones it leaves out come from the next source. */
export type IndentationLayer = Partial<ResolvedIndentation>;

/** Where an indentation property came from, in precedence order (see `resolveIndentation`). */
export type IndentationSource =
  | "file"
  | "editorconfig"
  | "override"
  | "detected"
  | "language"
  | "default";

export interface IndentationInputs {
  /** The file's resolved (highlighter) language ID. */
  language: string | null;
  /** The file's `.editorconfig` properties. */
  editorConfig?: EditorConfigProperties;
  /** Detected from the file's content (`detectIndentation`). */
  detected?: IndentationLayer;
  /** Chosen for this file in its open tab (the indentation status item). */
  fileChoice?: IndentationLayer;
}

export interface IndentationResolution {
  indentation: ResolvedIndentation;
  sources: Record<keyof ResolvedIndentation, IndentationSource>;
  /** The per-extension override matching the file, whether or not a higher source outranks it. */
  override: IndentationOverride | null;
}

/**
 * Resolve indentation for a file, property by property (`insertSpaces`, `tabSize`, `indentSize`):
 * each comes from the first of these sources that sets it.
 *
 * 1. The choice made for this file in its open tab.
 * 2. The file's `.editorconfig`: the project's committed convention, which its formatters follow
 *    too, so it outranks Loxel's settings, as it does in VS Code and JetBrains IDEs.
 * 3. The user's per-extension override, which applies to every project.
 * 4. Detection from the file's content, so editing an existing file keeps its style.
 * 5. The built-in default for the file's resolved language. One its syntax requires (make's tabs)
 *    comes before detection instead.
 * 6. The global default, which sets every property.
 */
export function resolveIndentation(
  editor: EditorSettings,
  filePath: string,
  { language, editorConfig = {}, detected = {}, fileChoice = {} }: IndentationInputs,
): IndentationResolution {
  const override = findIndentationOverride(editor.overrides, filePath) ?? null;
  const builtin = language ? BUILTIN_LANGUAGE_INDENTATION.get(language) : undefined;
  const detectedLayer: [IndentationSource, IndentationLayer] = ["detected", detected];
  const languageLayer: [IndentationSource, IndentationLayer] = [
    "language",
    builtin ? defaultsLayer(builtin) : {},
  ];
  const layers: [IndentationSource, IndentationLayer][] = [
    ["file", fileChoice],
    ["editorconfig", editorConfigLayer(editorConfig)],
    ["override", override ? defaultsLayer(override) : {}],
    ...(builtin?.required ? [languageLayer, detectedLayer] : [detectedLayer, languageLayer]),
    ["default", defaultsLayer(editor.indentation)],
  ];
  const [insertSpaces, insertSpacesSource] = resolveProperty(layers, "insertSpaces");
  const [tabSize, tabSizeSource] = resolveProperty(layers, "tabSize");
  const [indentSize, indentSizeSource] = resolveProperty(layers, "indentSize");
  return {
    indentation: { insertSpaces, tabSize, indentSize },
    sources: {
      insertSpaces: insertSpacesSource,
      tabSize: tabSizeSource,
      indentSize: indentSizeSource,
    },
    override,
  };
}

function resolveProperty<K extends keyof ResolvedIndentation>(
  layers: [IndentationSource, IndentationLayer][],
  key: K,
): [ResolvedIndentation[K], IndentationSource] {
  for (const [source, layer] of layers) {
    const value = layer[key];
    if (value !== undefined) return [value, source];
  }
  throw new Error(`No indentation source sets ${key}`);
}

function defaultsLayer({ tabSize, insertSpaces }: IndentationDefaults): IndentationLayer {
  return { tabSize, insertSpaces, indentSize: tabSize };
}

function editorConfigLayer(editorConfig: EditorConfigProperties): IndentationLayer {
  const layer: IndentationLayer = {};
  if (editorConfig.indentStyle) layer.insertSpaces = editorConfig.indentStyle === "space";
  // Not `indentSize`: `tab_width` is a tab's display width and says nothing about indentation.
  if (editorConfig.tabWidth !== undefined) layer.tabSize = editorConfig.tabWidth;
  if (editorConfig.indentSize !== undefined) layer.indentSize = editorConfig.indentSize;
  return layer;
}

function findIndentationOverride(
  overrides: IndentationOverride[],
  filePath: string,
): IndentationOverride | undefined {
  const basename = filePath.slice(filePath.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  if (dot === -1) return undefined;
  const ext = basename.slice(dot + 1).toLowerCase();
  if (!ext) return undefined;
  return overrides.find((o) => o.extension.toLowerCase() === ext);
}

/** Per-zone default: size + which panel is active, or `false` (zone closed). */
export interface ZoneDefault {
  size: number;
  activePanel: PanelId;
}

/**
 * Layout settings define the DEFAULT initial state for new worktrees only.
 * Once a worktree is opened, its layout is persisted independently via
 * scoped stores (toolbar entries, active panels, sidebar sizes) and
 * dockview serialization (panel positions, group structure).
 */
export interface LayoutSettings {
  zoneDefaults: {
    left: ZoneDefault | false;
    bottom: ZoneDefault | false;
    right: ZoneDefault | false;
  };
  /** Ordered panel IDs per zone. Order determines toolbar icon order. */
  zonePanelOrder: Record<SidebarZone, SidebarPanelId[]>;
}

// ---------------------------------------------------------------------------
// File Associations (language override per glob)
// ---------------------------------------------------------------------------

export interface FileAssociation {
  id: string;
  /** Glob pattern, e.g. "tsconfig.json" or "tsconfig.*.json" (with leading double-star). */
  glob: string;
  /** Language ID override, e.g. "jsonc", "json", "yaml". */
  language: string;
  enabled: boolean;
}

import { EXT_TO_LANG, FILENAME_TO_LANG } from "@/lib/highlighter";

function fileAssocId(glob: string): string {
  return `builtin-fa:${glob}`;
}

function fa(glob: string, language: string): FileAssociation {
  return { id: fileAssocId(glob), glob, language, enabled: true };
}

/**
 * Built-in file association defaults. Generated from EXT_TO_LANG and
 * FILENAME_TO_LANG in highlighter.ts, plus glob-based overrides that
 * exact-filename matching can't express.
 */
export const BUILTIN_FILE_ASSOCIATIONS: FileAssociation[] = [
  // Glob-based overrides (must come first — checked before extension defaults)
  fa("**/tsconfig.json", "jsonc"),
  fa("**/tsconfig.*.json", "jsonc"),
  fa("**/jsconfig.json", "jsonc"),
  fa("**/jsconfig.*.json", "jsonc"),
  fa("**/deno.json", "jsonc"),
  fa("**/.vscode/*.json", "jsonc"),
  fa("**/*.code-workspace", "jsonc"),

  // pip requirements and constraints files (pip-tools inputs use .in).
  fa("**/requirements*.txt", "pip-requirements"),
  fa("**/requirements*.in", "pip-requirements"),
  fa("**/requirements/*.txt", "pip-requirements"),
  fa("**/constraints*.txt", "pip-requirements"),

  // Cargo's older config name; `config` alone says nothing about the format.
  fa("**/.cargo/config", "toml"),

  // libc++ and libstdc++ headers such as <vector> have no extension. Only those: these directories
  // also hold files like module.modulemap, and anything with an extension resolves on its own.
  fa("**/c++/v1/**/!(*.*)", "cpp"),
  fa("**/include/c++/**/!(*.*)", "cpp"),

  // Filename-based defaults (from FILENAME_TO_LANG)
  ...Object.entries(FILENAME_TO_LANG).map(([name, lang]) => fa(`**/${name}`, lang)),

  // Extension-based defaults (from EXT_TO_LANG)
  ...Object.entries(EXT_TO_LANG).map(([ext, lang]) => fa(`**/*.${ext}`, lang)),
];

/**
 * Factory for memoized selectors that merge builtin defaults with user overrides.
 * Builtins are always present; user entries with a builtin ID only override `enabled`.
 * When `userFirst` is true, user entries appear before builtins (for precedence ordering).
 */
function createBuiltinMergeSelector<T extends { id: string; enabled: boolean }>(
  getItems: (s: SettingsState) => T[],
  builtins: readonly T[],
  builtinPrefix: string,
  userFirst?: boolean,
): (s: SettingsState) => T[] {
  let prev: T[] | undefined;
  let cached: T[] = [];
  return (s) => {
    const items = getItems(s);
    if (items === prev) return cached;
    prev = items;
    const userById = new Map(items.map((m) => [m.id, m]));
    const userEntries = items.filter((e) => !e.id.startsWith(builtinPrefix));
    const builtinEntries = builtins.map((b) => {
      const override = userById.get(b.id);
      return override ? { ...b, enabled: override.enabled } : b;
    });
    cached = userFirst ? [...userEntries, ...builtinEntries] : [...builtinEntries, ...userEntries];
    return cached;
  };
}

/** User entries first for first-match-wins precedence in resolveLanguage(). */
export const selectEffectiveFileAssociations = createBuiltinMergeSelector(
  (s) => s.fileAssociations,
  BUILTIN_FILE_ASSOCIATIONS,
  "builtin-fa:",
  true,
);

// ---------------------------------------------------------------------------
// JSON / YAML / TOML Schema Mappings
// ---------------------------------------------------------------------------

export interface SchemaMapping extends SchemaFileMatch {
  id: string;
  url: string;
  enabled: boolean;
}

/** Stable IDs for built-in schemas (derived from glob, never changes). */
function builtinId(glob: string): string {
  return `builtin:${glob}`;
}

/**
 * Built-in schema defaults. Computed at runtime, not stored.
 * User entries are additive; a stored entry with a builtin ID only overrides `enabled`.
 */
export const BUILTIN_SCHEMA_DEFAULTS: SchemaMapping[] = [
  {
    id: builtinId("**/tsconfig.json"),
    glob: "**/tsconfig.json",
    url: "https://json.schemastore.org/tsconfig",
    enabled: true,
  },
  {
    id: builtinId("**/package.json"),
    glob: "**/package.json",
    url: "https://json.schemastore.org/package",
    enabled: true,
  },
  {
    id: builtinId("**/jsconfig.json"),
    glob: "**/jsconfig.json",
    url: "https://json.schemastore.org/jsconfig.json",
    enabled: true,
  },
  {
    id: builtinId("**/{.babelrc,.babelrc.json,babel.config.json}"),
    glob: "**/{.babelrc,.babelrc.json,babel.config.json}",
    url: "https://json.schemastore.org/babelrc.json",
    enabled: true,
  },
  // YAML only: this schema `$ref`s a sibling file, which only the YAML server can ask for (Monaco's
  // JSON worker gets schemas inline and would report the reference as a problem on every file).
  {
    id: builtinId("**/.eslintrc.{yml,yaml}"),
    glob: "**/.eslintrc.{yml,yaml}",
    url: "https://json.schemastore.org/eslintrc.json",
    enabled: true,
  },
  {
    id: builtinId("**/lerna.json"),
    glob: "**/lerna.json",
    url: "https://json.schemastore.org/lerna.json",
    enabled: true,
  },
  {
    id: builtinId("**/.lintstagedrc{,.json,.yml,.yaml}"),
    glob: "**/.lintstagedrc{,.json,.yml,.yaml}",
    url: "https://json.schemastore.org/lintstagedrc.schema.json",
    enabled: true,
  },
  {
    id: builtinId("**/pnpm-workspace.yaml"),
    glob: "**/pnpm-workspace.yaml",
    url: "https://json.schemastore.org/pnpm-workspace.json",
    enabled: true,
  },
  {
    id: builtinId("**/.prettierrc{,.json,.yml,.yaml}"),
    glob: "**/.prettierrc{,.json,.yml,.yaml}",
    url: "https://json.schemastore.org/prettierrc.json",
    enabled: true,
  },
  {
    id: builtinId(".github/workflows/*.{yml,yaml}"),
    glob: ".github/workflows/*.{yml,yaml}",
    url: "https://json.schemastore.org/github-workflow",
    enabled: true,
  },
  {
    id: builtinId(".github/actions/**/*.{yml,yaml}"),
    glob: ".github/actions/**/*.{yml,yaml}",
    url: "https://json.schemastore.org/github-action",
    enabled: true,
  },
  {
    id: builtinId("**/pyproject.toml"),
    glob: "**/pyproject.toml",
    url: "https://json.schemastore.org/pyproject.json",
    enabled: true,
  },
  {
    id: builtinId("**/Cargo.toml"),
    glob: "**/Cargo.toml",
    url: "https://json.schemastore.org/cargo.json",
    enabled: true,
  },
  {
    id: builtinId("**/.cargo/config.toml"),
    glob: "**/.cargo/config.toml",
    url: "https://json.schemastore.org/cargo-config.json",
    enabled: true,
  },
  {
    id: builtinId("**/rust-toolchain.toml"),
    glob: "**/rust-toolchain.toml",
    url: "https://json.schemastore.org/rust-toolchain.json",
    enabled: true,
  },
  {
    id: builtinId("**/{ruff,.ruff}.toml"),
    glob: "**/{ruff,.ruff}.toml",
    url: "https://json.schemastore.org/ruff.json",
    enabled: true,
  },
  {
    id: builtinId("**/uv.toml"),
    glob: "**/uv.toml",
    url: "https://json.schemastore.org/uv.json",
    enabled: true,
  },
  {
    id: builtinId("**/{rustfmt,.rustfmt}.toml"),
    glob: "**/{rustfmt,.rustfmt}.toml",
    url: "https://json.schemastore.org/rustfmt.json",
    enabled: true,
  },
];

/**
 * User entries first: Tombi applies the first schema matching a TOML file, so a user mapping
 * overrides a built-in one for the same file. JSON and YAML combine every matching schema.
 */
export const selectEffectiveSchemas = createBuiltinMergeSelector(
  (s) => s.schemas,
  BUILTIN_SCHEMA_DEFAULTS,
  "builtin:",
  true,
);

type SettingsSection =
  | "general"
  | "appearance"
  | "keybindings"
  | "layout"
  | "terminal"
  | "browser"
  | "editor"
  | "schemas"
  | "fileAssociations"
  | "security"
  | "worktrees";

export interface SettingsState {
  /** Color theme. Dark by default. */
  theme: ThemePreference;
  /** The color theme each mode uses, and the user's own themes. */
  themes: ThemeSettings;
  layout: LayoutSettings;
  terminal: TerminalSettings;
  editor: EditorSettings;
  fonts: FontSettings;
  /** User-added schemas + builtin overrides (disabled builtins). */
  schemas: SchemaMapping[];
  /** User file association overrides (language per glob). */
  fileAssociations: FileAssociation[];
  /** Auto-reveal active editor file in project explorer on tab switch. */
  autoRevealInExplorer: boolean;
  /** Check for updates when the server starts. The server reads this from the persisted settings. */
  autoCheckForUpdates: boolean;
  /** Keep a history for the Resource Monitor. The server reads this, and deletes it when off. */
  resourceHistory: boolean;
  browser: BrowserSettings;

  // Transient UI state (not persisted)
  /** Whether the Settings dialog is open (in its panel mode Settings opens in the app panel column). */
  isOpen: boolean;
  activeSection: SettingsSection;

  setTheme: (theme: ThemePreference) => void;

  // Terminal actions
  updateTerminal: (partial: Partial<TerminalSettings>) => void;

  // Color theme actions
  /** Use a theme for the mode of its base. */
  setModeTheme: (base: ThemeBase, themeId: string) => void;
  /**
   * Add a theme from a file and use it for its mode. One with the name and base of a custom theme
   * replaces it and keeps its id; one named like a built-in gets " (imported)". Returns its id.
   */
  importTheme: (theme: ParsedTheme) => string;
  /** Copy a theme as a new custom one and use it for its mode. Returns its id. */
  duplicateTheme: (themeId: string) => string | null;
  /** Change a custom theme's name or colors; built-ins do not change. */
  updateTheme: (themeId: string, patch: Partial<Omit<LoxelTheme, "id" | "base">>) => void;
  /** Remove a custom theme; a mode using it goes back to its built-in. */
  removeTheme: (themeId: string) => void;

  // Layout actions
  updateLayout: (partial: Partial<LayoutSettings>) => void;
  setZoneDefault: (zone: SidebarZone, value: ZoneDefault | false) => void;
  movePanel: (panelId: SidebarPanelId, targetZone: SidebarZone, insertIndex: number) => void;

  // Editor actions
  updateEditorIndentation: (partial: Partial<IndentationDefaults>) => void;
  setEditorInlayHints: (mode: InlayHintsMode) => void;
  addEditorOverride: (extension: string, tabSize: number, insertSpaces: boolean) => void;
  updateEditorOverride: (id: string, updates: Partial<Omit<IndentationOverride, "id">>) => void;
  removeEditorOverride: (id: string) => void;

  // Formatting actions
  updateFormatting: (
    partial: Partial<Omit<FormattingSettings, "overrides" | "markdownOutput">>,
  ) => void;
  updateMarkdownOutput: (partial: Partial<MarkdownOutputSettings>) => void;
  addFormatterOverride: (extensions: string, command: string, args: string) => void;
  updateFormatterOverride: (id: string, updates: Partial<Omit<FormatterOverride, "id">>) => void;
  removeFormatterOverride: (id: string) => void;

  // Font actions
  updateFont: <K extends FontKind>(kind: K, partial: Partial<FontSettings[K]>) => void;

  // Schema actions
  addSchema: (glob: string, url: string) => void;
  updateSchema: (
    id: string,
    updates: Partial<Pick<SchemaMapping, "glob" | "exclude" | "url" | "enabled">>,
  ) => void;
  removeSchema: (id: string) => void;
  toggleSchema: (id: string) => void;

  // File association actions
  addFileAssociation: (glob: string, language: string) => void;
  updateFileAssociation: (
    id: string,
    updates: Partial<Pick<FileAssociation, "glob" | "language" | "enabled">>,
  ) => void;
  removeFileAssociation: (id: string) => void;
  toggleFileAssociation: (id: string) => void;

  // Auto-reveal
  setAutoRevealInExplorer: (enabled: boolean) => void;

  // Updates
  setAutoCheckForUpdates: (enabled: boolean) => void;
  setResourceHistory: (enabled: boolean) => void;

  // Browser actions
  /** Allow or block notifications from a site, or forget its decision (`null`) so it asks again. */
  setNotificationSite: (origin: string, decision: NotificationSiteDecision | null) => void;
  /**
   * Mute or snooze a site's notifications, or unmute it (`null`). Only a site with a decision can
   * be muted, so every mute shows in Settings > Browser and goes when the site is forgotten.
   */
  setNotificationMute: (origin: string, mute: NotificationMute | null) => void;
  /** Allow or block a site's use of `devices`, or forget it (`null`) so the site asks again. */
  setMediaSite: (
    origin: string,
    devices: readonly MediaDevice[],
    decision: MediaDecision | null,
  ) => void;
  /** Allow or block a site's links to other apps of `scheme`, or forget it (`null`) so it asks. */
  setExternalAppSite: (origin: string, scheme: string, decision: SiteDecision | null) => void;
  /** Allow or block a site's access to the local network, or forget it (`null`) so it asks. */
  setLocalNetworkSite: (origin: string, decision: SiteDecision | null) => void;
  /** Set how much background browser pages may cost before they are frozen or unloaded. */
  setBackgroundTabs: (mode: BackgroundTabsMode) => void;

  // Wt config actions

  // UI actions
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

function buildDefaultZonePanelOrder(): Record<SidebarZone, SidebarPanelId[]> {
  const order: Record<SidebarZone, SidebarPanelId[]> = { left: [], bottom: [], right: [] };
  for (const def of SIDEBAR_PANELS) {
    order[def.defaultZone].push(def.id as SidebarPanelId);
  }
  return order;
}

const DEFAULT_LAYOUT: LayoutSettings = {
  zoneDefaults: { left: false, bottom: false, right: false },
  zonePanelOrder: buildDefaultZonePanelOrder(),
};

/**
 * Takes a removed panel out of persisted layout settings: its zone opens with the zone's first
 * remaining panel instead, or closed when none remain.
 */
function stripPanelFromLayout(layout: unknown, panelId: string): void {
  if (typeof layout !== "object" || layout === null) return;
  const { zonePanelOrder, zoneDefaults } = layout as Record<string, unknown>;
  const order =
    typeof zonePanelOrder === "object" && zonePanelOrder !== null
      ? (zonePanelOrder as Record<string, unknown>)
      : {};
  const remaining = (zone: string): unknown[] => {
    const panels = order[zone];
    return Array.isArray(panels) ? panels.filter((id) => id !== panelId) : [];
  };
  for (const zone of Object.keys(order)) {
    if (Array.isArray(order[zone])) order[zone] = remaining(zone);
  }
  if (typeof zoneDefaults !== "object" || zoneDefaults === null) return;
  const defaults = zoneDefaults as Record<string, unknown>;
  for (const [zone, value] of Object.entries(defaults)) {
    if (typeof value !== "object" || value === null) continue;
    const zoneDefault = value as Record<string, unknown>;
    if (zoneDefault.activePanel !== panelId) continue;
    const [first] = remaining(zone);
    defaults[zone] = first === undefined ? false : { ...zoneDefault, activePanel: first };
  }
}

function newThemeId(): string {
  return `custom:${crypto.randomUUID()}`;
}

/** The persisted slice of the settings store; cross-window sync applies the same slice. */
export function persistedSettings(state: SettingsState) {
  return {
    theme: state.theme,
    themes: state.themes,
    layout: state.layout,
    terminal: state.terminal,
    editor: state.editor,
    fonts: state.fonts,
    schemas: state.schemas,
    fileAssociations: state.fileAssociations,
    autoRevealInExplorer: state.autoRevealInExplorer,
    autoCheckForUpdates: state.autoCheckForUpdates,
    resourceHistory: state.resourceHistory,
    browser: state.browser,
  };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      theme: "dark",
      layout: structuredClone(DEFAULT_LAYOUT),
      terminal: {
        scrollbackLines: DEFAULT_TERMINAL_SCROLLBACK,
        notificationSequences: { ...DEFAULT_NOTIFICATION_SEQUENCES },
        activatePythonEnv: true,
        whenQuitting: DEFAULT_WHEN_QUITTING,
        bidiText: false,
        agentTerminals: DEFAULT_AGENT_TERMINAL_POLICY,
      },
      themes: structuredClone(DEFAULT_THEME_SETTINGS),
      editor: structuredClone(DEFAULT_EDITOR_SETTINGS),
      fonts: structuredClone(DEFAULT_FONT_SETTINGS),
      schemas: [],
      fileAssociations: [],
      autoRevealInExplorer: false,
      autoCheckForUpdates: true,
      resourceHistory: true,
      browser: {
        notificationSites: {},
        notificationMutes: {},
        mediaSites: {},
        externalAppSites: {},
        localNetworkSites: {},
        backgroundTabs: DEFAULT_BACKGROUND_TABS,
      },

      isOpen: false,
      activeSection: "general",

      setTheme: (theme) => set({ theme }),

      // -- Terminal --

      updateTerminal: (partial) => set((s) => ({ terminal: { ...s.terminal, ...partial } })),

      // -- Color themes --

      setModeTheme: (base, themeId) => set((s) => ({ themes: { ...s.themes, [base]: themeId } })),

      importTheme: (parsed) => {
        const { custom } = get().themes;
        const name = BUILTIN_THEMES.some((b) => b.name === parsed.name)
          ? `${parsed.name} (imported)`
          : parsed.name;
        const previous = custom.find((t) => t.name === name && t.base === parsed.base);
        const theme: LoxelTheme = { ...parsed, name, id: previous?.id ?? newThemeId() };
        set((s) => ({
          themes: {
            ...s.themes,
            [theme.base]: theme.id,
            custom: previous
              ? s.themes.custom.map((t) => (t.id === theme.id ? theme : t))
              : [...s.themes.custom, theme],
          },
        }));
        return theme.id;
      },

      duplicateTheme: (themeId) => {
        const { themes } = get();
        const source = allThemes(themes).find((t) => t.id === themeId);
        if (!source) return null;
        const names = new Set(allThemes(themes).map((t) => t.name));
        let name = `${source.name} copy`;
        for (let n = 2; names.has(name); n++) name = `${source.name} copy ${n}`;
        const theme: LoxelTheme = { ...structuredClone(source), id: newThemeId(), name };
        set((s) => ({
          themes: { ...s.themes, [theme.base]: theme.id, custom: [...s.themes.custom, theme] },
        }));
        return theme.id;
      },

      updateTheme: (themeId, patch) =>
        set((s) => {
          if (isBuiltinTheme(themeId)) return {};
          const custom = s.themes.custom.map((t) => (t.id === themeId ? { ...t, ...patch } : t));
          return { themes: { ...s.themes, custom } };
        }),

      removeTheme: (themeId) =>
        set((s) => {
          const { light, dark, custom } = s.themes;
          return {
            themes: {
              light: light === themeId ? DEFAULT_THEME_SETTINGS.light : light,
              dark: dark === themeId ? DEFAULT_THEME_SETTINGS.dark : dark,
              custom: custom.filter((t) => t.id !== themeId),
            },
          };
        }),

      // -- Layout --

      updateLayout: (partial) => set((s) => ({ layout: { ...s.layout, ...partial } })),

      setZoneDefault: (zone, value) =>
        set((s) => ({
          layout: { ...s.layout, zoneDefaults: { ...s.layout.zoneDefaults, [zone]: value } },
        })),

      movePanel: (panelId, targetZone, insertIndex) =>
        set((s) => {
          const allowed = ALLOWED_ZONES[panelId as PanelId];
          if (allowed && !allowed.includes(targetZone)) return {};

          const zonePanelOrder = structuredClone(s.layout.zonePanelOrder);

          for (const zone of SIDEBAR_ZONES) {
            const idx = zonePanelOrder[zone].indexOf(panelId);
            if (idx !== -1) {
              zonePanelOrder[zone].splice(idx, 1);
              break;
            }
          }

          const clamped = Math.min(insertIndex, zonePanelOrder[targetZone].length);
          zonePanelOrder[targetZone].splice(clamped, 0, panelId);

          // Keep activePanel in sync with the first panel in each zone.
          // The UI shows "Default" on index 0 and the description says
          // "the top panel in each zone opens by default".
          const zoneDefaults = { ...s.layout.zoneDefaults };
          for (const z of SIDEBAR_ZONES) {
            const zd = zoneDefaults[z];
            if (!zd) continue;
            const first = zonePanelOrder[z][0];
            if (!first) {
              zoneDefaults[z] = false;
            } else if (zd.activePanel !== first) {
              zoneDefaults[z] = { ...zd, activePanel: first };
            }
          }
          return { layout: { ...s.layout, zonePanelOrder, zoneDefaults } };
        }),

      // -- Editor --

      updateEditorIndentation: (partial) =>
        set((s) => ({
          editor: { ...s.editor, indentation: { ...s.editor.indentation, ...partial } },
        })),

      setEditorInlayHints: (mode) => set((s) => ({ editor: { ...s.editor, inlayHints: mode } })),

      addEditorOverride: (extension, tabSize, insertSpaces) =>
        set((s) => {
          const normalized = extension.toLowerCase().replace(/^\./, "");
          if (
            normalized &&
            s.editor.overrides.some((o) => o.extension.toLowerCase() === normalized)
          )
            return {};
          return {
            editor: {
              ...s.editor,
              overrides: [
                ...s.editor.overrides,
                { id: crypto.randomUUID(), extension: normalized, tabSize, insertSpaces },
              ],
            },
          };
        }),

      updateEditorOverride: (id, updates) =>
        set((s) => ({
          editor: {
            ...s.editor,
            overrides: s.editor.overrides.map((o) => (o.id === id ? { ...o, ...updates } : o)),
          },
        })),

      removeEditorOverride: (id) =>
        set((s) => ({
          editor: { ...s.editor, overrides: s.editor.overrides.filter((o) => o.id !== id) },
        })),

      // -- Formatting --

      updateFormatting: (partial) =>
        set((s) => ({
          editor: { ...s.editor, formatting: { ...s.editor.formatting, ...partial } },
        })),

      updateMarkdownOutput: (partial) =>
        set((s) => ({
          editor: {
            ...s.editor,
            formatting: {
              ...s.editor.formatting,
              markdownOutput: { ...s.editor.formatting.markdownOutput, ...partial },
            },
          },
        })),

      addFormatterOverride: (extensions, command, args) =>
        set((s) => ({
          editor: {
            ...s.editor,
            formatting: {
              ...s.editor.formatting,
              overrides: [
                ...s.editor.formatting.overrides,
                { id: crypto.randomUUID(), extensions, command, args },
              ],
            },
          },
        })),

      updateFormatterOverride: (id, updates) =>
        set((s) => ({
          editor: {
            ...s.editor,
            formatting: {
              ...s.editor.formatting,
              overrides: s.editor.formatting.overrides.map((o) =>
                o.id === id ? { ...o, ...updates } : o,
              ),
            },
          },
        })),

      removeFormatterOverride: (id) =>
        set((s) => ({
          editor: {
            ...s.editor,
            formatting: {
              ...s.editor.formatting,
              overrides: s.editor.formatting.overrides.filter((o) => o.id !== id),
            },
          },
        })),

      // -- Fonts --

      updateFont: (kind, partial) =>
        set((s) => ({ fonts: { ...s.fonts, [kind]: { ...s.fonts[kind], ...partial } } })),

      // -- Schemas --

      addSchema: (glob, url) =>
        set((s) => ({
          schemas: [...s.schemas, { id: crypto.randomUUID(), glob, url, enabled: true }],
        })),

      updateSchema: (id, updates) =>
        set((s) => ({ schemas: s.schemas.map((m) => (m.id === id ? { ...m, ...updates } : m)) })),

      removeSchema: (id) => set((s) => ({ schemas: s.schemas.filter((m) => m.id !== id) })),

      toggleSchema: (id) =>
        set((s) => {
          const existing = s.schemas.find((m) => m.id === id);
          if (existing) {
            // Toggle existing entry
            return {
              schemas: s.schemas.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)),
            };
          }
          // Toggling a builtin that has no stored override — store a disabled override
          const builtin = BUILTIN_SCHEMA_DEFAULTS.find((b) => b.id === id);
          if (builtin) {
            return { schemas: [...s.schemas, { ...builtin, enabled: !builtin.enabled }] };
          }
          return {};
        }),

      // -- File associations --

      addFileAssociation: (glob, language) =>
        set((s) => ({
          fileAssociations: [
            ...s.fileAssociations,
            { id: crypto.randomUUID(), glob, language, enabled: true },
          ],
        })),

      updateFileAssociation: (id, updates) =>
        set((s) => ({
          fileAssociations: s.fileAssociations.map((m) => (m.id === id ? { ...m, ...updates } : m)),
        })),

      removeFileAssociation: (id) =>
        set((s) => ({ fileAssociations: s.fileAssociations.filter((m) => m.id !== id) })),

      toggleFileAssociation: (id) =>
        set((s) => {
          const existing = s.fileAssociations.find((m) => m.id === id);
          if (existing) {
            return {
              fileAssociations: s.fileAssociations.map((m) =>
                m.id === id ? { ...m, enabled: !m.enabled } : m,
              ),
            };
          }
          const builtin = BUILTIN_FILE_ASSOCIATIONS.find((b) => b.id === id);
          if (builtin) {
            return {
              fileAssociations: [...s.fileAssociations, { ...builtin, enabled: !builtin.enabled }],
            };
          }
          return {};
        }),

      // -- Auto-reveal --

      setAutoRevealInExplorer: (enabled) => set({ autoRevealInExplorer: enabled }),

      // -- Updates --

      setAutoCheckForUpdates: (enabled) => set({ autoCheckForUpdates: enabled }),

      setResourceHistory: (enabled) => set({ resourceHistory: enabled }),

      // -- Browser --

      setNotificationSite: (origin, decision) =>
        set((s) => {
          const { [origin]: _previous, ...others } = s.browser.notificationSites;
          const notificationSites = decision ? { ...others, [origin]: decision } : others;
          if (decision) return { browser: { ...s.browser, notificationSites } };
          // A forgotten site starts over: if it is allowed again, it isn't still muted.
          const { [origin]: _mute, ...notificationMutes } = s.browser.notificationMutes;
          return { browser: { ...s.browser, notificationSites, notificationMutes } };
        }),

      setNotificationMute: (origin, mute) =>
        set((s) => {
          if (mute && !s.browser.notificationSites[origin]) return {};
          const now = Date.now();
          const notificationMutes = Object.fromEntries(
            Object.entries(s.browser.notificationMutes).filter(
              ([other, m]) => other !== origin && isMuteActive(m, now),
            ),
          );
          if (mute) notificationMutes[origin] = mute;
          return { browser: { ...s.browser, notificationMutes } };
        }),

      setMediaSite: (origin, devices, decision) =>
        set((s) => ({
          browser: {
            ...s.browser,
            mediaSites: withMediaDecision(s.browser.mediaSites, origin, devices, decision),
          },
        })),

      setExternalAppSite: (origin, scheme, decision) =>
        set((s) => ({
          browser: {
            ...s.browser,
            externalAppSites: withExternalAppDecision(
              s.browser.externalAppSites,
              origin,
              scheme,
              decision,
            ),
          },
        })),

      setLocalNetworkSite: (origin, decision) =>
        set((s) => {
          const { [origin]: _previous, ...others } = s.browser.localNetworkSites;
          const localNetworkSites = decision ? { ...others, [origin]: decision } : others;
          return { browser: { ...s.browser, localNetworkSites } };
        }),

      setBackgroundTabs: (mode) =>
        set((s) => ({ browser: { ...s.browser, backgroundTabs: mode } })),

      // -- UI --

      // In its panel mode Settings opens in the app panel column instead of the dialog.
      openSettings: (section) => {
        if (section) set({ activeSection: section });
        if (opensAsPanel("settings")) useAppPanelsStore.getState().setOpen("settings");
        else set({ isOpen: true });
      },
      closeSettings: () => set({ isOpen: false }),
    }),
    {
      name: `${STORAGE_PREFIX}-settings`,
      storage: createJSONStorage(() => serverSettingsStorage),
      partialize: persistedSettings,
      merge: (persisted, current) => ({
        ...current,
        ...(typeof persisted === "object" && persisted !== null
          ? withValidSettings(persisted)
          : {}),
      }),
      version: 18,
      migrate: (persisted, version) => {
        if (typeof persisted !== "object" || persisted === null) return persisted as SettingsState;
        const state = persisted as Record<string, unknown>;

        if (version === 0) {
          // v0 → v1: panelDefaultZones → zonePanelOrder
          const layout =
            typeof state.layout === "object" && state.layout !== null
              ? (state.layout as Record<string, unknown>)
              : undefined;
          if (layout && typeof layout.panelDefaultZones === "object" && layout.panelDefaultZones) {
            const map = layout.panelDefaultZones as Record<SidebarPanelId, SidebarZone>;
            const order: Record<SidebarZone, SidebarPanelId[]> = {
              left: [],
              bottom: [],
              right: [],
            };
            for (const def of SIDEBAR_PANELS) {
              const zone = map[def.id as SidebarPanelId] ?? def.defaultZone;
              order[zone].push(def.id as SidebarPanelId);
            }
            layout.zonePanelOrder = order;
            delete layout.panelDefaultZones;
          }
        }

        if (version <= 2) {
          // v2 → v3: "terminal" sidebar panel was removed — strip from zonePanelOrder
          const layout =
            typeof state.layout === "object" && state.layout !== null
              ? (state.layout as Record<string, unknown>)
              : undefined;
          if (layout && typeof layout.zonePanelOrder === "object" && layout.zonePanelOrder) {
            const order = layout.zonePanelOrder as Record<string, string[]>;
            for (const zone of ["left", "bottom", "right"]) {
              if (Array.isArray(order[zone])) {
                order[zone] = order[zone].filter((id: string) => id !== "terminal");
              }
            }
          }
        }

        if (version <= 3) {
          // v3 → v4: add terminal settings with default scrollback
          if (!state.terminal) {
            state.terminal = { scrollbackLines: DEFAULT_TERMINAL_SCROLLBACK };
          }
        }

        if (version <= 4) {
          // v4 → v5: add notification sequences to terminal settings
          const terminal =
            typeof state.terminal === "object" && state.terminal !== null
              ? (state.terminal as Record<string, unknown>)
              : undefined;
          if (terminal && !terminal.notificationSequences) {
            terminal.notificationSequences = { ...DEFAULT_NOTIFICATION_SEQUENCES };
          }
        }

        if (version <= 5) {
          // v5 → v6: add schemas array
          if (!Array.isArray(state.schemas)) {
            state.schemas = [];
          }
        }

        if (version <= 6) {
          // v6 → v7: add editor indentation settings
          if (!state.editor) {
            state.editor = structuredClone(DEFAULT_EDITOR_SETTINGS);
          }
        }

        if (version <= 7) {
          // v7 → v8: add formatting settings to editor
          const editor =
            typeof state.editor === "object" && state.editor !== null
              ? (state.editor as Record<string, unknown>)
              : undefined;
          if (editor && !editor.formatting) {
            editor.formatting = structuredClone(DEFAULT_FORMATTING_SETTINGS);
          }
        }

        if (version <= 8) {
          // v8 → v9: add file associations array
          if (!Array.isArray(state.fileAssociations)) {
            state.fileAssociations = [];
          }
        }

        if (version <= 9) {
          // v9 → v10: add auto-reveal in explorer setting
          if (state.autoRevealInExplorer === undefined) {
            state.autoRevealInExplorer = false;
          }
        }

        if (version <= 10) {
          // v10 → v11: add Python environment activation to terminal settings
          const terminal =
            typeof state.terminal === "object" && state.terminal !== null
              ? (state.terminal as Record<string, unknown>)
              : undefined;
          if (terminal && typeof terminal.activatePythonEnv !== "boolean") {
            terminal.activatePythonEnv = true;
          }
        }

        if (version <= 11) {
          // v11 → v12: add automatic update check setting
          if (typeof state.autoCheckForUpdates !== "boolean") {
            state.autoCheckForUpdates = true;
          }
        }

        if (version <= 12) {
          // v12 → v13: the built-in coding agent was removed. Its settings, and the steps that
          // used to shape them, are gone for rows of every older version.
          delete state.models;
          delete state.codingAgent;
          stripPanelFromLayout(state.layout, "forkTree");
        }

        if (version <= 13) {
          // v13 → v14: add the inlay hints setting to editor
          const editor =
            typeof state.editor === "object" && state.editor !== null
              ? (state.editor as Record<string, unknown>)
              : undefined;
          if (editor && !editor.inlayHints) {
            editor.inlayHints = DEFAULT_EDITOR_SETTINGS.inlayHints;
          }
        }

        if (version <= 15) {
          // v15 → v16: add font settings
          if (typeof state.fonts !== "object" || state.fonts === null) {
            state.fonts = structuredClone(DEFAULT_FONT_SETTINGS);
          }
        }

        if (version <= 16) {
          // v16 → v17: add markdown output markers to formatting settings
          const editor =
            typeof state.editor === "object" && state.editor !== null
              ? (state.editor as Record<string, unknown>)
              : undefined;
          const formatting =
            editor && typeof editor.formatting === "object" && editor.formatting !== null
              ? (editor.formatting as Record<string, unknown>)
              : undefined;
          if (formatting) {
            formatting.markdownOutput = parseMarkdownOutputSettings(formatting.markdownOutput);
          }
        }

        if (version <= 17) {
          // v17 → v18: add browser settings (per-site notification decisions)
          if (typeof state.browser !== "object" || state.browser === null) {
            state.browser = { notificationSites: {} };
          }
        }

        // zustand migrations receive unknown and must return the store type.
        // Structural guards above ensure each field is valid before narrowing.
        return state as unknown as SettingsState;
      },
    },
  ),
);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Resolved layout config for use by createDefaultLayout. */
export interface EffectiveLayoutConfig {
  zoneDefaults: {
    left: ZoneDefault | false;
    bottom: ZoneDefault | false;
    right: ZoneDefault | false;
  };
  zonePanelOrder: Record<SidebarZone, SidebarPanelId[]>;
}

export function getEffectiveLayoutConfig(): EffectiveLayoutConfig {
  const { layout } = useSettingsStore.getState();
  const zonePanelOrder = fixedBottomZone(layout.zonePanelOrder);

  // The bottom zone is not configurable: its panels, closed.
  const zoneDefaults: Record<SidebarZone, ZoneDefault | false> = {
    ...layout.zoneDefaults,
    bottom: false,
  };
  for (const zone of SIDEBAR_ZONES) {
    const zd = zoneDefaults[zone];
    if (!zd) continue;
    const zonePanels = zonePanelOrder[zone];
    if (!zonePanels.includes(zd.activePanel as SidebarPanelId)) {
      zoneDefaults[zone] = zonePanels[0] ? { ...zd, activePanel: zonePanels[0] } : false;
    }
  }

  return { zoneDefaults, zonePanelOrder };
}

/**
 * The panel order with the bottom zone as it always is (its own panels, in their default order),
 * and the side zones holding only panels allowed in them, every side panel in one of them (a panel
 * missing from both, as in settings saved before it could be moved, goes to its default zone).
 */
function fixedBottomZone(
  order: Record<SidebarZone, SidebarPanelId[]>,
): Record<SidebarZone, SidebarPanelId[]> {
  const defaults = buildDefaultZonePanelOrder();
  const side = (zone: "left" | "right") =>
    order[zone].filter((id) => ALLOWED_ZONES[id as PanelId].includes(zone));
  const left = side("left");
  const right = side("right");
  for (const zone of ["left", "right"] as const) {
    for (const id of defaults[zone]) {
      if (!left.includes(id) && !right.includes(id)) (zone === "left" ? left : right).push(id);
    }
  }
  return { left, bottom: defaults.bottom, right };
}

/** Build toolbar entries from a zonePanelOrder config. Single source for this derivation. */
export function buildToolbarEntries(zonePanelOrder: Record<SidebarZone, SidebarPanelId[]>) {
  return {
    leftEntries: zonePanelOrder.left.map((panelId) => ({ panelId })),
    bottomEntries: zonePanelOrder.bottom.map((panelId) => ({ panelId })),
    rightEntries: zonePanelOrder.right.map((panelId) => ({ panelId })),
  };
}

export { ZONE_INITIAL_SIZES as ZONE_FALLBACK_SIZES } from "./panel-config";
