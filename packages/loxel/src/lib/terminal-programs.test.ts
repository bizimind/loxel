import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { TERMINAL_PROGRAMS, identifyProgram, programToShow } from "./terminal-programs";

const PUBLIC = join(import.meta.dir, "../../public");

describe("identifyProgram", () => {
  const cases: [string, string[], string | undefined][] = [
    ["a plain command", ["claude", "-c"], "claude"],
    ["a path", ["/opt/homebrew/bin/codex"], "codex"],
    ["a login shell", ["-zsh"], undefined],
    ["a .bin script", ["node", "/a/node_modules/.bin/../vite/bin/vite.js"], "vite"],
    ["a package's cli.js", ["node", "/a/node_modules/@playwright/test/cli.js"], "playwright"],
    [
      "the innermost package",
      ["node", "/a/node_modules/.pnpm/jest@1/node_modules/jest/bin/x.js"],
      "jest",
    ],
    ["a script after an option with a value", ["node", "--import", "tsx", "/b/next"], "nextjs"],
    ["a folder after --cwd", ["bun", "--cwd", "/p/vite", "test"], "bun"],
    ["the user's own script with a known name", ["node", "/x/git.js"], "node"],
    ["Yarn's release file", ["node", "/a/.yarn/releases/yarn-4.1.0.cjs", "dev"], "yarn"],
    ["Gradle's Java program", ["/usr/bin/java", "-jar", "/a/gradle/gradle-wrapper.jar"], "gradle"],
    ["another Java program", ["java", "-jar", "app.jar"], undefined],
    ["a title in brackets", ["node (vitest)", ""], "vitest"],
    ["a Python module", ["/usr/bin/python3.13", "-m", "pytest", "-x"], "pytest"],
    ["an unknown script", ["node", "server.js", "vite"], "node"],
    ["inline code that names a program", ["node", "-e", "/a/node_modules/vite/bin/x"], "node"],
    ["inline Python code", ["python3", "-c", "vite"], "python"],
    // Takes minutes if the search for the package is not linear.
    ["a very long path", ["node", `/${"a".repeat(1_000_000)}`], "node"],
    ["an interpreter alone", ["/Library/Python.app/Contents/MacOS/Python"], "python"],
    ["a title set by the program", ["npm run dev"], "npm"],
    ["a title with a version", ["next-server (v16.1.0)"], "nextjs"],
    ["an empty command line", [], undefined],
  ];
  test.each(cases)("%s", (_, args, expected) => {
    expect(identifyProgram(args)).toBe(expected);
  });
});

describe("programToShow", () => {
  const at = (pid: number, parent: number, ...args: string[]) => ({ pid, parent, args });

  test("prefers a program to the runner that started it", () => {
    const processes = [at(10, 1, "pnpm", "run", "dev"), at(11, 10, "node", "/b/bin/vite.js")];
    expect(programToShow({ leader: 10, processes })).toBe("vite");
  });

  test("prefers the program closest to the shell", () => {
    const processes = [
      at(12, 11, "node", "/b/bin/vite.js"),
      at(11, 10, "sh", "-c", "vite"),
      at(10, 1, "node", "/b/playwright"),
    ];
    expect(programToShow({ leader: 10, processes })).toBe("playwright");
  });

  test("prefers what the leader runs to a process that lost its parent", () => {
    const processes = [at(9, 1, "vite"), at(10, 5, "claude")];
    expect(programToShow({ leader: 10, processes })).toBe("claude");
    expect(programToShow({ leader: 8, processes: [at(9, 1, "vite")] })).toBe("vite");
  });

  test("shows the outermost runner when there is nothing else", () => {
    const processes = [at(10, 1, "pnpm", "dev"), at(11, 10, "node", "a.js")];
    expect(programToShow({ leader: 10, processes })).toBe("pnpm");
  });

  test("shows nothing for unknown programs", () => {
    expect(programToShow({ leader: 10, processes: [at(10, 1, "./my-tool")] })).toBeNull();
    expect(programToShow({ leader: 10, processes: [] })).toBeNull();
  });
});

test("every icon exists, and every file in terminal-icons is used and licensed", async () => {
  const used = [...TERMINAL_PROGRAMS.values()].flatMap(({ icon }) =>
    typeof icon === "string" ? [icon] : [icon.dark, icon.light],
  );
  expect(used.filter((path) => !existsSync(join(PUBLIC, path)))).toEqual([]);

  const files = readdirSync(join(PUBLIC, "terminal-icons")).filter((name) => name.endsWith(".svg"));
  expect(files.filter((name) => !used.includes(`terminal-icons/${name}`))).toEqual([]);
  const licenses = await Bun.file(join(PUBLIC, "terminal-icons/LICENSES.md")).text();
  expect(files.filter((name) => !licenses.includes(`| \`${name}\``))).toEqual([]);
});

test("no command belongs to two programs", () => {
  const commands = [...TERMINAL_PROGRAMS.values()].flatMap((program) => program.commands);
  expect(commands.length).toBe(new Set(commands).size);
});
