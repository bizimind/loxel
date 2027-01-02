import { expect, test } from "bun:test";

import { render } from "@testing-library/react";

import { TerminalProgramIcon } from "./TerminalProgramIcon";

const show = (program: string | null | undefined) =>
  render(<TerminalProgramIcon program={program} />).container;

test("shows a known program's logo with the terminal badge", () => {
  const icon = show("claude");
  expect(icon.querySelector("img")?.getAttribute("src")).toBe("./terminal-icons/claude.svg");
  expect(icon.querySelector('[data-kind="terminal"]')).not.toBeNull();
  expect(icon.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Claude Code");
});

test("has a logo for each theme where one would not be visible in both", () => {
  const sources = [...show("codex").querySelectorAll("img")].map((img) => img.getAttribute("src"));
  expect(sources).toEqual(["./terminal-icons/codex-dark.svg", "./terminal-icons/codex-light.svg"]);
});

test.each([null, undefined, "not-in-the-catalog"])("shows the plain icon for %p", (program) => {
  const icon = show(program);
  expect(icon.querySelector("img")).toBeNull();
  expect(icon.querySelector("[data-kind]")).toBeNull();
});
