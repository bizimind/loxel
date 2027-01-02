/**
 * The programs whose logo a terminal's tab shows while they run in it, and how each is recognized
 * from its command line. The server looks for them (`src/server/terminal-program-watcher.ts`), and
 * the tab draws them (`TerminalProgramIcon`). Icons and their licenses: `public/terminal-icons/`.
 */

interface TerminalProgram {
  /** As its tab's tooltip calls it. */
  name: string;
  /** The command names it runs as. */
  commands: readonly string[];
  /** The npm packages it runs from, when the script's own name (`cli.js`) doesn't tell. */
  packages?: readonly string[];
  /** It mostly runs other programs, so any other program found with it is shown instead. */
  isRunner?: true;
  /** Under `public/`. A logo that is black or white has one for each theme. */
  icon: string | { dark: string; light: string };
}

const logo = (name: string) => `terminal-icons/${name}.svg`;
const themedLogo = (name: string) => ({ dark: logo(`${name}-dark`), light: logo(`${name}-light`) });

const PROGRAMS: Record<string, TerminalProgram> = {
  // Coding agents
  claude: {
    name: "Claude Code",
    commands: ["claude"],
    packages: ["@anthropic-ai/claude-code"],
    icon: logo("claude"),
  },
  codex: {
    name: "Codex",
    commands: ["codex"],
    packages: ["@openai/codex"],
    icon: themedLogo("codex"),
  },
  antigravity: { name: "Antigravity", commands: ["agy", "antigravity"], icon: logo("antigravity") },
  gemini: {
    name: "Gemini CLI",
    commands: ["gemini"],
    packages: ["@google/gemini-cli"],
    icon: logo("gemini"),
  },
  copilot: {
    name: "GitHub Copilot",
    commands: ["copilot"],
    packages: ["@github/copilot"],
    icon: themedLogo("copilot"),
  },
  cursor: { name: "Cursor", commands: ["cursor-agent"], icon: themedLogo("cursor") },
  opencode: {
    name: "OpenCode",
    commands: ["opencode"],
    packages: ["opencode-ai"],
    icon: themedLogo("opencode"),
  },
  amp: { name: "Amp", commands: ["amp"], packages: ["@sourcegraph/amp"], icon: logo("amp") },
  goose: { name: "Goose", commands: ["goose"], icon: themedLogo("goose") },

  // Dev servers and builds
  vite: { name: "Vite", commands: ["vite"], packages: ["vite"], icon: "icons/vite_dark.svg" },
  nextjs: {
    name: "Next.js",
    commands: ["next", "next-server"],
    packages: ["next"],
    icon: themedLogo("nextjs"),
  },
  astro: {
    name: "Astro",
    commands: ["astro"],
    packages: ["astro"],
    icon: { dark: "icons/astro.svg", light: logo("astro-light") },
  },
  nuxt: {
    name: "Nuxt",
    commands: ["nuxt", "nuxi"],
    packages: ["nuxt", "nuxi"],
    icon: logo("nuxt"),
  },
  webpack: {
    name: "webpack",
    commands: ["webpack", "webpack-dev-server"],
    packages: ["webpack", "webpack-cli", "webpack-dev-server"],
    icon: logo("webpack"),
  },
  storybook: {
    name: "Storybook",
    commands: ["storybook"],
    packages: ["storybook"],
    icon: logo("storybook"),
  },
  expo: {
    name: "Expo",
    commands: ["expo"],
    packages: ["expo", "@expo/cli"],
    icon: themedLogo("expo"),
  },
  turborepo: {
    name: "Turborepo",
    commands: ["turbo"],
    packages: ["turbo"],
    icon: themedLogo("turborepo"),
  },
  nx: { name: "Nx", commands: ["nx"], packages: ["nx"], icon: themedLogo("nx") },
  wrangler: {
    name: "Wrangler",
    commands: ["wrangler"],
    packages: ["wrangler"],
    icon: logo("wrangler"),
  },

  // Tests
  playwright: {
    name: "Playwright",
    commands: ["playwright"],
    packages: ["playwright", "@playwright/test"],
    icon: logo("playwright"),
  },
  vitest: { name: "Vitest", commands: ["vitest"], packages: ["vitest"], icon: logo("vitest") },
  jest: { name: "Jest", commands: ["jest"], packages: ["jest", "jest-cli"], icon: logo("jest") },
  cypress: { name: "Cypress", commands: ["cypress"], packages: ["cypress"], icon: logo("cypress") },
  pytest: { name: "pytest", commands: ["pytest", "py.test"], icon: "icons/python.svg" },

  // Infrastructure and databases
  docker: { name: "Docker", commands: ["docker", "docker-compose"], icon: "icons/docker_dark.svg" },
  kubernetes: {
    name: "Kubernetes",
    commands: ["kubectl", "k9s", "helm", "minikube"],
    icon: logo("kubernetes"),
  },
  terraform: { name: "Terraform", commands: ["terraform"], icon: logo("terraform") },
  postgresql: {
    name: "PostgreSQL",
    commands: ["psql", "postgres", "pgcli"],
    icon: logo("postgresql"),
  },
  redis: { name: "Redis", commands: ["redis-cli", "redis-server"], icon: logo("redis") },
  mysql: { name: "MySQL", commands: ["mysql", "mysqld", "mycli"], icon: logo("mysql") },
  sqlite: { name: "SQLite", commands: ["sqlite3", "litecli"], icon: logo("sqlite") },

  // Terminal apps
  neovim: { name: "Neovim", commands: ["nvim"], icon: logo("neovim") },
  tmux: { name: "tmux", commands: ["tmux"], icon: logo("tmux") },
  git: { name: "Git", commands: ["git", "lazygit", "gitui", "tig"], icon: logo("git") },
  github: { name: "GitHub CLI", commands: ["gh"], icon: themedLogo("github") },

  // Frameworks and languages
  rails: { name: "Rails", commands: ["rails", "puma"], icon: logo("rails") },
  laravel: { name: "Laravel", commands: ["artisan"], icon: logo("laravel") },
  node: { name: "Node.js", commands: ["node"], isRunner: true, icon: logo("node") },
  bun: { name: "Bun", commands: ["bun", "bunx"], isRunner: true, icon: "icons/bun.svg" },
  deno: { name: "Deno", commands: ["deno"], isRunner: true, icon: logo("deno") },
  pnpm: { name: "pnpm", commands: ["pnpm", "pnpx"], isRunner: true, icon: "icons/pnpm_dark.svg" },
  npm: { name: "npm", commands: ["npm", "npx"], isRunner: true, icon: logo("npm") },
  yarn: { name: "Yarn", commands: ["yarn", "yarnpkg"], isRunner: true, icon: "icons/yarn.svg" },
  python: {
    name: "Python",
    commands: ["python", "ipython"],
    isRunner: true,
    icon: "icons/python.svg",
  },
  uv: { name: "uv", commands: ["uv", "uvx"], isRunner: true, icon: logo("uv") },
  cargo: { name: "Cargo", commands: ["cargo"], isRunner: true, icon: "icons/cargo_dark.svg" },
  go: { name: "Go", commands: ["go"], isRunner: true, icon: "icons/go_dark.svg" },
  ruby: {
    name: "Ruby",
    commands: ["ruby", "irb", "bundle", "rake"],
    isRunner: true,
    icon: "icons/ruby_dark.svg",
  },
  php: { name: "PHP", commands: ["php", "composer"], isRunner: true, icon: "icons/php_dark.svg" },
  gradle: {
    name: "Gradle",
    commands: ["gradle", "gradlew"],
    isRunner: true,
    icon: "icons/gradle.svg",
  },
  make: {
    name: "Make",
    commands: ["make", "gmake"],
    isRunner: true,
    icon: "icons/makefile_dark.svg",
  },
};

export const TERMINAL_PROGRAMS: ReadonlyMap<string, TerminalProgram> = new Map(
  Object.entries(PROGRAMS),
);

function index(names: (program: TerminalProgram) => readonly string[] | undefined) {
  return new Map(
    [...TERMINAL_PROGRAMS].flatMap(([id, program]) =>
      (names(program) ?? []).map((name) => [name, id] as const),
    ),
  );
}
const BY_COMMAND = index((program) => program.commands);
const BY_PACKAGE = index((program) => program.packages);

/** Programs whose first argument that is not an option is the script they run. */
const INTERPRETERS = new Set(["node", "bun", "deno", "python", "ruby", "php"]);
/** Their options that take the next argument as a value. */
const OPTIONS_WITH_VALUE = new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "-C",
  "--conditions",
  "--cwd",
  "--env-file",
  "-X",
  "-W",
]);

/** Their options that are followed by code instead of a script. */
const CODE_OPTIONS = new Set(["-e", "--eval", "-p", "--print", "-c"]);

/** The program with this command line, or undefined if it is none of {@link TERMINAL_PROGRAMS}. */
export function identifyProgram(args: readonly string[]): string | undefined {
  const [program = "", ...rest] = args;
  // Gradle's start script turns into its Java program.
  if (commandName(program) === "java" && rest.some((arg) => arg.endsWith("gradle-wrapper.jar"))) {
    return "gradle";
  }
  const own = byCommand(program);
  if (!own || !INTERPRETERS.has(own)) return own;
  return byScript(scriptOf(rest)) ?? own;
}

function byCommand(program: string): string | undefined {
  const name = commandName(program);
  // A program can set its title, which replaces its command line: `npm run dev`,
  // `next-server (v16)`, `node (vitest)`.
  const [, titled = ""] = /^node \((\w+)/.exec(program) ?? [];
  return (
    BY_COMMAND.get(name) ??
    BY_COMMAND.get(titled) ??
    BY_COMMAND.get(commandName(program.split(" ", 1)[0] ?? ""))
  );
}

/** `/usr/local/bin/python3.13` to `python`, `-zsh` to `zsh`. */
function commandName(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return name.replace(/^-/, "").replace(/^(python|ruby|php|node)[\d.]+$/, "$1");
}

function scriptOf(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    // `python -m pytest`
    if (arg === "-m") return args[i + 1];
    if (CODE_OPTIONS.has(arg)) return undefined;
    if (OPTIONS_WITH_VALUE.has(arg)) i++;
    else if (!arg.startsWith("-")) return arg;
  }
  return undefined;
}

function byScript(script: string | undefined): string | undefined {
  if (!script) return undefined;
  // `^` keeps this fast: without it, a long path that does not match is searched from every start.
  const [, packageName] = /^.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(script) ?? [];
  const byPackage = packageName === undefined ? undefined : BY_PACKAGE.get(packageName);
  if (byPackage) return byPackage;
  const name = commandName(script);
  const command = name.replace(/(-[\d.]+)?\.[cm]?js$/, "");
  // The user's own `git.js` is not Git.
  const isInstalled = /(^|\/)(node_modules|\.?bin|\.yarn\/releases)\//.test(script);
  return command === name || isInstalled ? BY_COMMAND.get(command) : undefined;
}

export interface ForegroundProcess {
  pid: number;
  parent: number;
  args: readonly string[];
}

/** The process group in the foreground of a terminal. */
export interface Foreground {
  /** The process the shell started, whose number is the group's. It can have ended before the rest. */
  leader: number;
  processes: readonly ForegroundProcess[];
}

/**
 * The program to show for a terminal. The one closest to the shell wins, so Playwright is shown
 * rather than the Vite it starts. Runners only count if there is nothing else: `pnpm dev` shows the
 * Vite below it. Processes that lost their parent only count if the leader leads to none.
 */
export function programToShow({ leader, processes }: Foreground): string | null {
  const pids = new Set(processes.map(({ pid }) => pid));
  return (
    closestProgram(
      processes.filter(({ pid }) => pid === leader),
      processes,
    ) ??
    closestProgram(
      processes.filter(({ parent }) => !pids.has(parent)),
      processes,
    )
  );
}

function closestProgram(
  roots: readonly ForegroundProcess[],
  processes: readonly ForegroundProcess[],
): string | null {
  let level = roots;
  let runner: string | null = null;
  while (level.length > 0) {
    for (const { args } of level) {
      const id = identifyProgram(args);
      if (id === undefined) continue;
      if (!TERMINAL_PROGRAMS.get(id)?.isRunner) return id;
      runner ??= id;
    }
    const parents = new Set(level.map(({ pid }) => pid));
    level = processes.filter(({ pid, parent }) => parents.has(parent) && !parents.has(pid));
  }
  return runner;
}
