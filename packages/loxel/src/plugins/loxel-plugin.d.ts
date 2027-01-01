/**
 * The Loxel plugin SDK: the global `loxel` in every plugin page. A plugin written in JavaScript
 * gets completion and checks from it with:
 *
 *   // @ts-check
 *   /// <reference path="<path to>/loxel-plugin.d.ts" />
 */

declare namespace Loxel {
  interface Worktree {
    name: string;
    /** Null while no branch is checked out. */
    branch: string | null;
    project: string;
  }

  interface Theme {
    type: "light" | "dark";
    /** What the page has as CSS variables, `--loxel-<name>`: colors, and the `font`. */
    values: Record<string, string>;
  }

  interface Context {
    /** The worktree this panel is about, or null when none is open. */
    worktree: Worktree | null;
    theme: Theme;
    /** What the panel was opened with by `openPanel`, or null. */
    input: unknown;
  }

  interface Sdk {
    /** The SDK's version. It only changes when something existing changes meaning. */
    readonly version: 1;

    /** Calls `callback` now and each time the context changes. Returns a function that stops. */
    onContext(callback: (context: Context) => void): () => void;

    /** Opens another of this plugin's panels. Works only right after the user clicked or typed. */
    openPanel(panelId: string, input?: unknown): Promise<void>;

    /** The plugin's own storage, shared by its panels and kept until the plugin is removed. */
    readonly storage: {
      get(key: string): Promise<unknown>;
      set(key: string, value: unknown): Promise<void>;
      remove(key: string): Promise<void>;
    };
  }
}

declare const loxel: Loxel.Sdk;
