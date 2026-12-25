/**
 * Arguments of the `loxel` CLI: `loxel <target>...`, `loxel --browser-use`, `loxel browser-use`,
 * `loxel terminal`, `loxel tabs` and `loxel group`, with the open flags: the layout flags that place
 * the new panel, the worktree it goes to, and whether it takes focus. Shared by the CLI and its tests; the requests themselves are in
 * open-request.ts, browser-control-request.ts and tabs-request.ts.
 */
import { resolve } from "node:path";

import { shellQuote } from "@bizimind/wt/lib";

import { type PageAddress, parsePageId } from "./api/browser-page-id";
import {
  BROWSER_USE_COMMANDS,
  type BrowserUseRequest,
  browserUseCommandSchema,
} from "./api/browser-use-model";
import type { PanelOpenOptions, PanelPlacement } from "./api/panel-placement-model";
import { SPLIT_DIRECTIONS, isSplitDirection } from "./api/panel-placement-model";
import type { TabTarget, TabsCommand } from "./api/tabs-command-model";
import type { OpenRequest, OpenTerminalRequest } from "./open-request";
import { isHttpUrl } from "./url-utils";

/**
 * Arguments made only of these characters need no quoting: no whitespace, no quotes, and none of
 * the characters that start tilde, parameter, glob or command substitution. Leaving such words bare
 * keeps the command word unquoted, which POSIX shells require for alias expansion.
 */
const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

const quoteArg = (arg: string): string => (SAFE_WORD.test(arg) ? arg : shellQuote(arg));

const OPEN_FLAGS =
  "[--split left|right|up|down | --replace] [--group <tab>] [--worktree <path>] [--focus | --no-focus]";

const TERMINAL_SYNOPSIS = `loxel terminal [--cwd <dir>] [--title <name>] ${OPEN_FLAGS} [--] [command...]`;

const CONTROL_SYNOPSIS = `loxel --browser-use ${OPEN_FLAGS} [--incognito] <url>\n       loxel --browser-use [--worktree <path>] [--focus | --no-focus] --tab <tab>`;

const BROWSER_USE_SYNOPSIS = "loxel browser-use <page> <command> [args...]";

const TABS_SYNOPSIS = [
  "loxel tabs --json [--worktree <path>]",
  "loxel tabs move <tab> (--group <group> [--first] | --before <tab> | --after <tab>) [--worktree <path>]",
  "loxel tabs focus <tab> [--worktree <path>]",
  "loxel tabs close <tab>... [--force] [--worktree <path>]",
].join("\n       ");

const GROUP_SYNOPSIS = [
  "loxel group merge <group> --into <group> [--worktree <path>]",
  "loxel group maximize <tab | group> [--worktree <path>]",
  "loxel group restore [--worktree <path>]",
].join("\n       ");

export const OPEN_USAGE = `usage: loxel ${OPEN_FLAGS} [--incognito] <file | folder | url>...\n       ${CONTROL_SYNOPSIS}\n       ${BROWSER_USE_SYNOPSIS}\n       ${TERMINAL_SYNOPSIS}\n       ${TABS_SYNOPSIS}\n       ${GROUP_SYNOPSIS}\n       loxel --version`;

/** Each `loxel browser-use` command with its arguments, padded to line up their help. */
function browserCommandLines(): string {
  const commands = Object.entries(BROWSER_USE_COMMANDS).map(
    ([name, { args, help }]): [string, string] => [args ? `${name} ${args}` : name, help],
  );
  const width = Math.max(...commands.map(([synopsis]) => synopsis.length));
  return commands.map(([synopsis, help]) => `  ${synopsis.padEnd(width)}  ${help}`).join("\n");
}

export const BROWSER_USE_USAGE = `usage: ${CONTROL_SYNOPSIS}\n       ${BROWSER_USE_SYNOPSIS}\n\n<page> is the page id \`loxel --browser-use\` prints. Commands:\n${browserCommandLines()}`;

export const TERMINAL_USAGE = `usage: ${TERMINAL_SYNOPSIS}`;

export const TABS_USAGE = `usage: ${TABS_SYNOPSIS}`;

export const GROUP_USAGE = `usage: ${GROUP_SYNOPSIS}`;

const usageError = (message: string, usage: string): Error => new Error(`${message}\n${usage}`);

interface Flag {
  name: string;
  /** The flag's value, inline (`--flag=value`) or the next argument. */
  value: () => string;
  /** Reject an inline value on a flag that takes none. */
  noValue: () => void;
}

/**
 * Read `args`, calling `onFlag` for each flag; it returns false for a flag it does not know. `--`
 * ends the flags, and with `untilPositional` so does the first argument that is not a flag.
 * Returns the positional arguments, in order.
 */
function scanArgs(
  args: string[],
  usage: string,
  untilPositional: boolean,
  onFlag: (flag: Flag) => boolean,
): string[] {
  const positional: string[] = [];
  let i = 0;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "--") return [...positional, ...args.slice(i + 1)];
    // A bare `-` is a name, as in getopt.
    if (arg === "-" || !arg.startsWith("-")) {
      if (untilPositional) return [...positional, ...args.slice(i)];
      positional.push(arg);
      i++;
      continue;
    }
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg : arg.slice(0, equals);
    const inlineValue = equals === -1 ? null : arg.slice(equals + 1);
    i++;
    const flag: Flag = {
      name,
      value: () => {
        if (inlineValue !== null) return inlineValue;
        const next = args[i];
        if (next === undefined) throw usageError(`${name} needs a value`, usage);
        i++;
        return next;
      },
      noValue: () => {
        if (inlineValue !== null) throw usageError(`${name} takes no value`, usage);
      },
    };
    if (!onFlag(flag)) throw usageError(`unknown option ${name}`, usage);
  }
  return positional;
}

/** The open flags given. */
interface OpenFlags extends PanelOpenOptions {
  /** `--worktree`, resolved against the base directory: a directory in the worktree to open in. */
  worktree?: string;
}

/**
 * Collects the open flags. `--group` keeps the name as typed (a tab title) and also resolves it
 * against `baseDir` (the path of a file open in a tab); the server drops the path if nothing
 * exists there. Focus is left unset unless a flag names it: its default depends on the caller.
 */
function openFlags(baseDir: string, usage: string) {
  const placement: PanelPlacement = {};
  const focus = new Set<boolean>();
  const worktree = worktreeFlag(baseDir, usage);
  return {
    read(flag: Flag): boolean {
      switch (flag.name) {
        case "--focus":
        case "--no-focus":
          flag.noValue();
          focus.add(flag.name === "--focus");
          return true;
        case "--split": {
          const direction = flag.value();
          if (!isSplitDirection(direction)) {
            throw usageError(`--split must be one of ${SPLIT_DIRECTIONS.join(", ")}`, usage);
          }
          placement.split = direction;
          return true;
        }
        case "--replace":
          flag.noValue();
          placement.replace = true;
          return true;
        case "--group": {
          const name = flag.value();
          if (name === "") throw usageError("--group needs a tab title or file path", usage);
          placement.group = { name, path: resolve(baseDir, name) };
          return true;
        }
        default:
          return worktree.read(flag);
      }
    },
    /** The flags given: a placement if any layout flag was, and so on for the others. */
    result(): OpenFlags {
      if (placement.split && placement.replace) {
        throw usageError("--split and --replace cannot be combined", usage);
      }
      if (focus.size > 1) throw usageError("--focus and --no-focus cannot be combined", usage);
      const [focused] = focus;
      return {
        ...(Object.keys(placement).length > 0 ? { placement } : {}),
        ...(focused === undefined ? {} : { focus: focused }),
        ...worktree.result(),
      };
    },
  };
}

/** `--incognito` and `--tab`, which `loxel --browser-use` reads. */
function controlFlags(usage: string) {
  let incognito = false;
  let tab: string | undefined;
  return {
    read(flag: Flag): boolean {
      switch (flag.name) {
        case "--incognito":
          flag.noValue();
          incognito = true;
          return true;
        case "--tab":
          tab = flag.value();
          if (tab === "") throw usageError("--tab needs a tab title or URL", usage);
          return true;
        default:
          return false;
      }
    },
    result: () => ({ incognito, tab }),
  };
}

/** What `loxel <target>...` opens: files, folders and URLs as typed, and how. */
export interface OpenArgs extends OpenFlags {
  targets: string[];
  /** `--incognito`: the targets, all URLs, open in incognito tabs. */
  incognito?: true;
}

/** What `loxel --browser-use` asks for control of, and how. */
export interface ControlArgs extends OpenFlags {
  /** A page to open in a new tab, or an open tab, named by its title or a URL it shows. */
  control: { url: string } | { tab: string };
  /** `--incognito`: the page opens in an incognito tab. */
  incognito?: true;
}

/**
 * Parse the arguments of `loxel <target>...`: one or more files, folders or URLs, with open flags
 * before, between or after them. A target that starts with a dash goes after `--`. `--replace`
 * takes a single target: each would close the tab the one before it just opened. `--incognito`
 * takes URLs only. With `--browser-use`, they are those of {@link ControlArgs} instead.
 */
export function parseOpenArgs(args: string[], baseDir: string): OpenArgs | ControlArgs {
  const flags = openFlags(baseDir, OPEN_USAGE);
  const controls = controlFlags(OPEN_USAGE);
  let control = false;
  const positional = scanArgs(args, OPEN_USAGE, false, (flag) => {
    if (flag.name !== "--browser-use") return controls.read(flag) || flags.read(flag);
    flag.noValue();
    control = true;
    return true;
  });
  const { incognito, tab } = controls.result();
  if (control) return controlArgs(positional, tab, flags.result(), incognito);
  if (tab !== undefined) throw usageError("--tab needs --browser-use", OPEN_USAGE);
  if (positional.length === 0) throw usageError("missing file, folder or URL", OPEN_USAGE);
  const result = flags.result();
  if (result.placement?.replace && positional.length > 1) {
    throw usageError(`--replace takes one target, got ${positional.length}`, OPEN_USAGE);
  }
  if (incognito && !positional.every((target) => isHttpUrl(target))) {
    throw usageError("--incognito opens http and https URLs only", OPEN_USAGE);
  }
  return { targets: positional, ...result, ...(incognito ? { incognito: true } : {}) };
}

/**
 * `loxel --browser-use`: exactly one http(s) URL, or `--tab`. A tab that is already open takes no
 * layout flags or `--incognito`, which say how a new one opens.
 */
function controlArgs(
  positional: string[],
  tab: string | undefined,
  flags: OpenFlags,
  incognito: boolean,
): ControlArgs {
  const usage = OPEN_USAGE;
  if (tab !== undefined) {
    if (positional.length > 0)
      throw usageError("--browser-use takes a URL or --tab, not both", usage);
    if (flags.placement || incognito) {
      throw usageError("--tab names an open tab: layout flags and --incognito do not apply", usage);
    }
    return { control: { tab }, ...flags };
  }
  const [url, ...rest] = positional;
  if (url === undefined) throw usageError("--browser-use needs a URL or --tab <tab>", usage);
  if (rest.length > 0) {
    throw usageError(`--browser-use takes one URL, got ${positional.length}`, usage);
  }
  if (!isHttpUrl(url)) {
    throw usageError("--browser-use opens http and https URLs only, not files or folders", usage);
  }
  return { control: { url }, ...flags, ...(incognito ? { incognito: true } : {}) };
}

/** A `loxel browser-use` command for a controlled page. */
export interface BrowserCommandArgs {
  /** The page id, as typed, and the address it names. */
  page: { id: string } & PageAddress;
  request: BrowserUseRequest;
  /** `screenshot`'s file, resolved against the base directory; never sent to Loxel. */
  file?: string;
}

/** What `loxel browser-use` does: print its usage, or run a command. */
export type BrowserUseArgs = { help: true } | BrowserCommandArgs;

/**
 * Parse the arguments after `browser-use`: the page id, then the command. `--help` before them
 * prints the usage. A command's arguments are passed as they are, except screenshot's `--full` and
 * endpoint's `--ws`, until `--`, which ends the flags.
 */
export function parseBrowserUseArgs(args: string[], baseDir: string): BrowserUseArgs {
  let help = false;
  const [id, name, ...rest] = scanArgs(args, BROWSER_USE_USAGE, true, (flag) => {
    if (flag.name !== "--help" && flag.name !== "-h") return false;
    flag.noValue();
    help = true;
    return true;
  });
  if (help || id === undefined || id === "help") return { help: true };
  const address = parsePageId(id);
  if (!address) {
    throw usageError(
      `not a page id: ${id} (\`loxel --browser-use <url>\` prints one)`,
      BROWSER_USE_USAGE,
    );
  }
  const page = { id, ...address };
  if (name === undefined) throw usageError("missing browser-use command", BROWSER_USE_USAGE);
  const command = browserUseCommandSchema.safeParse(name).data;
  if (!command) throw usageError(`unknown browser-use command ${name}`, BROWSER_USE_USAGE);

  const passed: string[] = [];
  let flagged = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--") {
      passed.push(...rest.slice(i + 1));
      break;
    }
    if (
      (command === "screenshot" && arg === "--full") ||
      (command === "endpoint" && arg === "--ws")
    )
      flagged = true;
    else passed.push(arg);
  }
  if (command === "endpoint") {
    return { page, request: { command, args: passed, ...(flagged ? { ws: true } : {}) } };
  }
  if (command !== "screenshot") return { page, request: { command, args: passed } };
  if (passed.length > 1) {
    throw usageError(`screenshot takes one file, got ${passed.length}`, BROWSER_USE_USAGE);
  }
  const [file] = passed;
  return {
    page,
    request: { command: "screenshot", args: [], ...(flagged ? { full: true } : {}) },
    ...(file === undefined ? {} : { file: resolve(baseDir, file) }),
  };
}

/** What `loxel terminal` opens, and how. */
export interface TerminalArgs extends OpenFlags {
  terminal: OpenTerminalRequest;
}

/**
 * Parse the arguments after `terminal`. Flags are read until `--` or the first argument that is
 * not a flag; everything after is the command. A single command argument is a shell command line
 * used verbatim (like tmux and ssh), so `loxel terminal 'cd src && make'` works. Several arguments
 * are quoted where needed and joined, so `loxel terminal -- claude "Fix the tests"` passes the
 * prompt to claude as one argument while the command word stays bare for alias expansion. Relative
 * `--cwd`, `--group` and `--worktree` values resolve against `baseDir`. The shell starts in `--cwd`,
 * else in the `--worktree` directory, else in `baseDir`.
 */
export function parseTerminalArgs(args: string[], baseDir: string): TerminalArgs {
  let cwd: string | undefined;
  let title: string | undefined;
  const flags = openFlags(baseDir, TERMINAL_USAGE);

  const commandArgs = scanArgs(args, TERMINAL_USAGE, true, (flag) => {
    switch (flag.name) {
      case "--cwd":
        cwd = resolve(baseDir, flag.value());
        return true;
      case "--title":
        title = flag.value();
        return true;
      default:
        return flags.read(flag);
    }
  });

  const command =
    commandArgs.length === 0
      ? undefined
      : commandArgs.length === 1
        ? commandArgs[0]
        : commandArgs.map(quoteArg).join(" ");

  const result = flags.result();
  return {
    terminal: {
      cwd: cwd ?? result.worktree ?? baseDir,
      ...(command ? { command } : {}),
      ...(title ? { title } : {}),
    },
    ...result,
  };
}

/** `--worktree`, resolved against `baseDir`: a directory in the worktree to act on. */
function worktreeFlag(baseDir: string, usage: string) {
  let worktree: string | undefined;
  return {
    read(flag: Flag): boolean {
      if (flag.name !== "--worktree") return false;
      const path = flag.value();
      if (path === "") throw usageError("--worktree needs a path", usage);
      worktree = resolve(baseDir, path);
      return true;
    },
    result: () => (worktree ? { worktree } : {}),
  };
}

/**
 * The flags saying where in the layout a tab goes: `--group <group>`, first in it with `--first`
 * and else last, `--before <tab>` or `--after <tab>`. Groups and tabs are named by their ids.
 */
function targetFlags(usage: string) {
  const targets: TabTarget[] = [];
  let first = false;
  return {
    read(flag: Flag): boolean {
      switch (flag.name) {
        case "--group":
          targets.push({ group: idValue(flag, usage) });
          return true;
        case "--before":
          targets.push({ before: idValue(flag, usage) });
          return true;
        case "--after":
          targets.push({ after: idValue(flag, usage) });
          return true;
        case "--first":
          flag.noValue();
          first = true;
          return true;
        default:
          return false;
      }
    },
    /** The target, or undefined when no flag names one. */
    result(): TabTarget | undefined {
      const [target, ...others] = targets;
      if (others.length > 0) {
        throw usageError("give only one of --group, --before and --after", usage);
      }
      if (!first) return target;
      if (!target || !("group" in target)) throw usageError("--first needs --group", usage);
      return { ...target, first };
    },
  };
}

function idValue(flag: Flag, usage: string): string {
  const id = flag.value();
  if (id === "") throw usageError(`${flag.name} needs an id from \`loxel tabs --json\``, usage);
  return id;
}

/** What `loxel tabs` and `loxel group` do: change the tabs of a worktree, or list them. */
export interface TabsArgs {
  /** `--worktree`, resolved against the base directory: a directory in the worktree. */
  worktree?: string;
  /** The change; absent to list the tabs. */
  command?: TabsCommand;
}

/**
 * Parse the arguments after `tabs`: a subcommand, or `--json`, which is required to list the tabs:
 * it is the only output there is, and leaves the plain command free for one made for people.
 */
export function parseTabsArgs(args: string[], baseDir: string): TabsArgs {
  const [name, ...rest] = args;
  switch (name) {
    case "move":
      return parseMove(rest, baseDir);
    case "focus": {
      const { ids, worktree } = parseIds(rest, baseDir, TABS_USAGE);
      return {
        command: { action: "focus", tab: onlyId(ids, "focus", "tab", TABS_USAGE) },
        ...worktree,
      };
    }
    case "close": {
      let force = false;
      const { ids, worktree } = parseIds(rest, baseDir, TABS_USAGE, (flag) => {
        if (flag.name !== "--force") return false;
        flag.noValue();
        force = true;
        return true;
      });
      if (ids.length === 0) throw usageError("close needs a tab", TABS_USAGE);
      return { command: { action: "close", tabs: ids, force }, ...worktree };
    }
    case undefined:
    default:
      return parseTabsList(args, baseDir);
  }
}

function parseTabsList(args: string[], baseDir: string): TabsArgs {
  let asJson = false;
  const { ids, worktree } = parseIds(args, baseDir, TABS_USAGE, (flag) => {
    if (flag.name !== "--json") return false;
    flag.noValue();
    asJson = true;
    return true;
  });
  const [extra] = ids;
  if (extra !== undefined) throw usageError(`tabs takes no argument ${extra}`, TABS_USAGE);
  if (!asJson) throw usageError("tabs needs --json", TABS_USAGE);
  return worktree;
}

function parseMove(args: string[], baseDir: string): TabsArgs {
  const targets = targetFlags(TABS_USAGE);
  const { ids, worktree } = parseIds(args, baseDir, TABS_USAGE, (flag) => targets.read(flag));
  const tab = onlyId(ids, "move", "tab", TABS_USAGE);
  const target = targets.result();
  if (!target) throw usageError("move needs --group, --before or --after", TABS_USAGE);
  return { command: { action: "move", tab, target }, ...worktree };
}

/** Parse the arguments after `group`. */
export function parseGroupArgs(args: string[], baseDir: string): TabsArgs {
  const [name, ...rest] = args;
  switch (name) {
    case "merge": {
      let into: string | undefined;
      const { ids, worktree } = parseIds(rest, baseDir, GROUP_USAGE, (flag) => {
        if (flag.name !== "--into") return false;
        into = idValue(flag, GROUP_USAGE);
        return true;
      });
      const group = onlyId(ids, "merge", "group", GROUP_USAGE);
      if (into === undefined) throw usageError("merge needs --into <group>", GROUP_USAGE);
      return { command: { action: "merge-groups", group, into }, ...worktree };
    }
    case "maximize": {
      const { ids, worktree } = parseIds(rest, baseDir, GROUP_USAGE);
      const target = onlyId(ids, "maximize", "tab or group", GROUP_USAGE);
      return { command: { action: "maximize", target }, ...worktree };
    }
    case "restore": {
      const { ids, worktree } = parseIds(rest, baseDir, GROUP_USAGE);
      if (ids.length > 0) throw usageError(`restore takes no argument ${ids[0]}`, GROUP_USAGE);
      return { command: { action: "restore" }, ...worktree };
    }
    case undefined:
      throw usageError("missing group command", GROUP_USAGE);
    default:
      throw usageError(`unknown group command ${name}`, GROUP_USAGE);
  }
}

/** The ids among `args`, with `--worktree` and the flags `readFlag` takes read from them. */
function parseIds(
  args: string[],
  baseDir: string,
  usage: string,
  readFlag: (flag: Flag) => boolean = () => false,
): { ids: string[]; worktree: Pick<TabsArgs, "worktree"> } {
  const worktree = worktreeFlag(baseDir, usage);
  const ids = scanArgs(args, usage, false, (flag) => readFlag(flag) || worktree.read(flag));
  if (ids.includes("")) throw usageError("an id cannot be empty", usage);
  return { ids, worktree: worktree.result() };
}

function onlyId(ids: string[], command: string, what: string, usage: string): string {
  const [id, ...extra] = ids;
  if (id === undefined) throw usageError(`${command} needs a ${what}`, usage);
  if (extra.length > 0) throw usageError(`${command} takes one ${what}, got ${ids.length}`, usage);
  return id;
}

/** One request of a command, with the prefix naming its target in messages when there are several. */
export interface PlannedOpen {
  label: string;
  /** Absent for a URL with no worktree to open in, which fails by itself. */
  request?: OpenRequest;
}

/**
 * The requests of `loxel <target>...`, in order. A command with a worktree opens every target
 * there: `pinnedWorktree` (`--worktree`) must be a project's, while `commandWorktree` (the one a URL
 * needs) is the CWD's, so a file ignores it if it is not. With neither, `urlsToWindow` (a Home
 * terminal's command) sends URLs with no worktree, for the window to open in what it shows. Several
 * targets with `--split` share one split, through a `batch` on their placement.
 */
export function planOpens(
  { targets, placement, incognito }: Pick<OpenArgs, "targets" | "placement" | "incognito">,
  {
    baseDir,
    pinnedWorktree,
    commandWorktree,
    urlsToWindow = false,
    options,
  }: {
    baseDir: string;
    pinnedWorktree: string | null;
    commandWorktree: string | null;
    urlsToWindow?: boolean;
    options: Pick<OpenRequest, "focus" | "windowId">;
  },
): PlannedOpen[] {
  const opened = {
    ...(targets.length > 1 && placement?.split
      ? { placement: { ...placement, batch: crypto.randomUUID() } }
      : placement
        ? { placement }
        : {}),
    ...options,
  };
  const page = { ...opened, ...(incognito ? { incognito } : {}) };
  const worktree = pinnedWorktree
    ? { pinWtPath: pinnedWorktree }
    : commandWorktree
      ? { commandWtPath: commandWorktree }
      : {};
  return targets.map((target) => {
    const label = targets.length > 1 ? `${target}: ` : "";
    if (!isHttpUrl(target)) {
      return { label, request: { filePath: resolve(baseDir, target), ...worktree, ...opened } };
    }
    if (commandWorktree)
      return { label, request: { url: target, wtPath: commandWorktree, ...page } };
    return urlsToWindow ? { label, request: { url: target, ...page } } : { label };
  });
}
