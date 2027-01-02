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

  interface GitStatus {
    branch: string | null;
    upstream: string | null;
    ahead: number;
    behind: number;
    staged: FileChange[];
    unstaged: FileChange[];
    conflicted: FileChange[];
    untracked: string[];
  }

  interface FileChange {
    path: string;
    oldPath?: string;
    status: "A" | "M" | "D" | "R" | "C" | "U";
  }

  interface Commit {
    hash: string;
    message: string;
    author: string;
    date: string;
  }

  interface RequestOptions {
    method?: "GET" | "POST";
    headers?: Record<string, string>;
    body?: string;
  }

  interface Response {
    status: number;
    headers: Record<string, string>;
    body: string;
  }

  interface RunResult {
    exitCode: number;
    stdout: string;
    stderr: string;
  }

  /**
   * Calls that need a permission say which. Without it in the manifest they are refused. Every call
   * rejects with an error that says what went wrong.
   */
  interface Sdk {
    /** The SDK's version. It only changes when something existing changes meaning. */
    readonly version: 1;

    /** Calls `callback` now and each time the context changes. Returns a function that stops. */
    onContext(callback: (context: Context) => void): () => void;

    /**
     * Opens another of this plugin's panels. Works only right after the user clicked or typed. A tab
     * gets `input` in its context, and keeps it.
     */
    openPanel(panelId: string, input?: unknown): Promise<void>;

    /** Needs `read: ["worktrees"]`. */
    readonly worktrees: { list(): Promise<Worktree[]> };

    /** About this panel's worktree. Needs `read: ["git"]`. */
    readonly git: {
      status(): Promise<GitStatus>;
      /** The latest commits, 50 unless `limit` says otherwise (at most 200). */
      log(options?: { limit?: number }): Promise<Commit[]>;
    };

    /** In this panel's worktree, by path from its root. Needs `read: ["files"]`. */
    readonly files: {
      read(path: string): Promise<string>;
      list(path?: string): Promise<{ name: string; type: "file" | "folder" | "link" }[]>;
    };

    /** Sends an https request. Needs the address's host in `hosts`. */
    request(url: string, options?: RequestOptions): Promise<Response>;

    /**
     * Opens a page in a browser tab. Needs its host in `links`, and works only right after the user
     * clicked or typed.
     */
    openLink(url: string): Promise<void>;

    /**
     * Runs a program in this panel's worktree and waits for it to end. Needs its name in `programs`.
     * There is no shell: each argument reaches the program as it is. Rejects when the program isn't
     * installed or takes over 30 seconds, but not when it fails: check `exitCode`.
     */
    run(program: string, args?: string[]): Promise<RunResult>;

    /** The plugin's own storage, shared by its panels and kept until the plugin is removed. */
    readonly storage: {
      get(key: string): Promise<unknown>;
      set(key: string, value: unknown): Promise<void>;
      remove(key: string): Promise<void>;
    };
  }
}

declare const loxel: Loxel.Sdk;
