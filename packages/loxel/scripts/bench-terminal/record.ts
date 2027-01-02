/**
 * Records a program's terminal output for the benchmark:
 *
 *   bun scripts/bench-terminal/record.ts --name claude --title "Claude Code" --kind agent \
 *     --cwd <throwaway repo> [--size 120x40] [--seconds 90] [--type "<ms>:<text>"]... \
 *     [--replace "<text>=<same-length text>"]... -- <command...>
 *
 * Agents print the account's name, email, plan and home path. Record in a throwaway repository,
 * replace those with `--replace`, and read the file before committing it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { parseArgs } from "node:util";

import { Terminal } from "@xterm/headless";

import { withoutAgentEnv } from "../../src/coding-agent-env";
import { withoutLoxelOverrides } from "../../src/loxel-overrides";
import { formatRecording, recordingPath, RECORDINGS_DIR } from "./recording";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: "string" },
    title: { type: "string" },
    kind: { type: "string", default: "agent" },
    cwd: { type: "string" },
    size: { type: "string", default: "120x40" },
    seconds: { type: "string", default: "90" },
    type: { type: "string", multiple: true, default: [] },
    replace: { type: "string", multiple: true, default: [] },
  },
});
const { name, title, kind, cwd } = values;
const [cols = 0, rows = 0] = values.size.split("x").map(Number);
if (!name || !title || !cwd || !positionals.length || !cols || !rows) {
  throw new Error("Usage: see the top of record.ts");
}
if (kind !== "agent" && kind !== "output") throw new Error("--kind is agent or output");

const decoder = new TextDecoder();
const chunks: [number, string][] = [];
let start = 0;
/** Answers the queries a TUI waits for at startup as a Loxel terminal does. */
const emulator = new Terminal({ cols, rows, allowProposedApi: true });
const proc = Bun.spawn(positionals, {
  cwd,
  env: {
    ...withoutLoxelOverrides(withoutAgentEnv(process.env)),
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
  },
  terminal: {
    cols,
    rows,
    data: (_terminal, data) => {
      const text = decoder.decode(data, { stream: true });
      if (text) chunks.push([Math.round(performance.now() - start), text]);
      emulator.write(data.slice());
    },
  },
});
emulator.onData((reply) => proc.terminal?.write(reply));
start = performance.now();
for (const typed of values.type) {
  const [, at = "0", text = ""] = /^(\d+):(.*)$/s.exec(typed) ?? [];
  setTimeout(
    () =>
      proc.terminal?.write(
        text.replaceAll(String.raw`\r`, "\r").replaceAll(String.raw`\e`, "\x1b"),
      ),
    Number(at),
  );
}
await Promise.race([proc.exited, Bun.sleep(Number(values.seconds) * 1000)]);
proc.kill();

const replacements: [string, string][] = values.replace.map((pair) => {
  const [from = "", to = ""] = pair.split("=");
  if (from.length !== to.length) throw new Error(`"${from}" and "${to}" differ in length`);
  return [from, to];
});
let text = formatRecording({ title, cols, rows, kind }, chunks);
for (const [from, to] of replacements) text = text.replaceAll(from, to);
mkdirSync(RECORDINGS_DIR, { recursive: true });
writeFileSync(recordingPath(name), text);
console.log(`${recordingPath(name)}: ${chunks.length} chunks, ${text.length} characters`);
for (const personal of [homedir(), userInfo().username]) {
  if (text.toLowerCase().includes(personal.toLowerCase()))
    console.warn(`It still contains "${personal}"`);
}
