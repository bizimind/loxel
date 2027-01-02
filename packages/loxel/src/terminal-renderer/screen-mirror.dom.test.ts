import { expect, test } from "bun:test";

import { Terminal } from "@xterm/headless";

import { ScreenSource } from "@/terminal-host/screen-source";
import { rowText } from "@/terminal-screen/screen-text";

import { changedRows, updateMirror } from "./screen-mirror";

test("the page's text is the screen's after every change", async () => {
  const terminal = new Terminal({ cols: 30, rows: 6, allowProposedApi: true });
  const source = new ScreenSource(terminal, () => {});
  const mirror = document.createElement("div");
  let reported: string[] = [];
  const print = (text: string) =>
    new Promise<void>((resolve) => {
      terminal.write(text, resolve);
    });
  const steps: (() => Promise<void> | void)[] = [
    () => print("$ ls\r\nREADME.md  漢字  👩‍💻"),
    () => print("\x1b[2;3Hoverwritten"),
    () => print(`\r\n${"a long line that wraps ".repeat(3)}`),
    () => terminal.resize(20, 9),
    () => print("\x1b[?1049h\x1b[HFULL SCREEN"),
    () => terminal.resize(40, 3),
    () => print("\x1b[?1049l\x1b[2J"),
  ];
  for (const step of steps) {
    await step();
    const now = source.capture().rows.map((row) => rowText(row).text);
    const changed = changedRows(reported, now);
    updateMirror(mirror, { type: "text", view: 1, rows: now.length, changed });
    reported = now;
    expect([...mirror.children].map((row) => row.ariaLabel)).toEqual(now);
    expect([...mirror.children].every((row) => row.getAttribute("role") === "listitem")).toBe(true);
  }
});
