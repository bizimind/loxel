import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listProcesses, listProcessesAsync } from "@/lib/process-tree";

import {
  listMacProcesses,
  parseMacArguments,
  parseMacProcesses,
  readMacArguments,
  readMacEnvironment,
} from "./macos-processes";
import {
  listAllProcesses,
  parseProcessList,
  readProcessDetails,
} from "./resource-monitor/process-reader";

/** What `KERN_PROCARGS2` returns for `strings`, which follow the path and its padding. */
function argumentBytes(count: number, path: string, strings: string[]): Uint8Array {
  const padded = path.padEnd(Math.ceil((path.length + 1) / 8) * 8, "\0");
  const text = Buffer.from(padded + strings.map((string) => `${string}\0`).join(""));
  return Buffer.concat([new Uint8Array(new Int32Array([count]).buffer), text]);
}

function parse(count: number, path: string, strings: string[]) {
  const parsed = parseMacArguments(argumentBytes(count, path, strings));
  return parsed && [parsed.arguments, parsed.environment()];
}

describe("parseMacArguments", () => {
  test("splits the arguments from the environment, whatever the length of the path", () => {
    for (const path of ["/bin/ab", "/bin/abc", "/bin/a b/node"]) {
      const strings = ["node", "", "a b.js", "TOKEN=x", "HOME=/a"];
      expect(parse(3, path, strings)).toEqual([
        ["node", "", "a b.js"],
        ["TOKEN=x", "HOME=/a"],
      ]);
    }
  });

  test("does not take the environment for the arguments of a process that emptied them", () => {
    expect(parse(1, "/usr/bin/perl", ["", "", "", "TOKEN=x"])?.[0]).toEqual([""]);
    expect(parse(2, "/usr/bin/perl", ["", "", "TOKEN=x"])?.[0]).toEqual(["", ""]);
  });

  test("ends the environment before the system's own strings", () => {
    // The process has made its arguments shorter.
    const strings = ["node", "", "", "A=1", "LOXEL_WORKTREE=/a b", "", "", "ptr_munge=", ""];
    expect(parse(1, "/bin/node", strings)?.[1]).toEqual(["A=1", "LOXEL_WORKTREE=/a b"]);
    expect(parse(1, "/bin/node", ["node"])?.[1]).toEqual([]);
  });

  test("accepts what is cut off, and refuses what it does not know", () => {
    expect(parse(5, "/bin/sh", ["sh", "-c"])?.[0]).toEqual(["sh", "-c"]);
    expect(parseMacArguments(argumentBytes(1, "/bin/sh", []).subarray(0, 8))?.arguments).toEqual(
      [],
    );
    expect(parseMacArguments(new Uint8Array(4))).toBeNull();
    expect(parse(-1, "/bin/sh", ["sh"])).toBeNull();
    // The arguments start right after the path.
    const unpadded = Buffer.from("\u0001\0\0\0/bin/bash\0bash\0");
    expect(parseMacArguments(unpadded)).toBeNull();
  });
});

test("parseMacProcesses refuses entries of another size", () => {
  expect(parseMacProcesses(new Uint8Array(1000), () => null)).toBeNull();
});

/** These only read, and compare with what `ps` prints. */
describe.if(process.platform === "darwin")("on this computer", () => {
  const ps = (...args: string[]) => {
    const env = { PATH: "/bin:/usr/bin", TZ: "UTC" };
    return Bun.spawnSync(["ps", ...args], { env }).stdout.toString();
  };

  test("lists what `ps` lists", async () => {
    const before = listMacProcesses();
    const listed = parseProcessList(
      ps("-A", "-o", "pid=,ppid=,stat=,tty=,rss=,flags=,lstart=,comm="),
    );
    const after = new Map(listMacProcesses()?.map((process) => [process.pid, process]));
    const fromPs = new Map(listed.map((process) => [process.pid, process]));
    if (!before) throw new Error("sysctl did not answer");

    // Some start, end or change while this runs.
    const steady = before.filter((process) => Bun.deepEquals(process, after.get(process.pid)));
    expect(steady.length).toBeGreaterThan(before.length / 2);
    for (const { name, group: _group, foregroundGroup: _foreground, ...process } of steady) {
      // `ps` prints the whole path, or the first argument, and not the name the system keeps.
      expect(name).not.toBe("");
      expect(fromPs.get(process.pid)).toMatchObject(process);
    }

    const details = await readProcessDetails(steady);
    let compared = 0;
    for (const { pid, zombie } of steady) {
      const detail = details.get(pid);
      if (zombie || !detail) continue;
      expect(detail.name).toBe(fromPs.get(pid)?.name ?? "");
      compared++;
    }
    expect(compared).toBeGreaterThan(steady.length / 2);
  });

  test("tells the same about a process as the list that ending and freezing use", async () => {
    const before = listMacProcesses() ?? [];
    const fromPs = listProcesses();
    expect((await listProcessesAsync()).has(process.pid)).toBe(true);
    const after = new Map(listMacProcesses()?.map((process) => [process.pid, process]));
    const steady = before.filter((process) => Bun.deepEquals(process, after.get(process.pid)));
    expect(steady.length).toBeGreaterThan(before.length / 2);
    for (const { pid, parent, group, zombie, stopped, started } of steady) {
      expect(fromPs.get(pid)).toEqual({ parent, group, zombie, stopped, started });
    }
  });

  test("tells the foreground group of a terminal as `ps` does", () => {
    const before = new Map(listMacProcesses()?.map((process) => [process.pid, process]));
    const rows = ps("-A", "-o", "pid=,tpgid=").trim().split("\n");
    const fromPs = new Map(
      rows.map((row) => row.trim().split(/\s+/).map(Number) as [number, number]),
    );
    const after = listMacProcesses() ?? [];
    // Only ones with a terminal: `ps` prints 0 or -1 for the others.
    const steady = after.filter(
      ({ pid, tty, foregroundGroup }) =>
        tty !== null && before.get(pid)?.foregroundGroup === foregroundGroup && fromPs.has(pid),
    );
    const differing = steady.filter((p) => fromPs.get(p.pid) !== p.foregroundGroup);
    expect(differing).toEqual([]);
  });

  test("finds the program of a process in a folder with a space in its name", async () => {
    const root = mkdtempSync(join(tmpdir(), "loxel a b-"));
    const script = join(root, "node_modules/vite/bin/vite.js");
    await Bun.write(script, "await Bun.stdin.text()");
    const proc = Bun.spawn([process.execPath, script], { stdin: "pipe", stdout: "ignore" });
    try {
      const listed = (await listAllProcesses()).filter(({ pid }) => pid === proc.pid);
      expect((await readProcessDetails(listed)).get(proc.pid)?.program).toBe("vite");
    } finally {
      proc.kill();
      await proc.exited;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("reads the command and the environment of a process", async () => {
    const proc = Bun.spawn([process.execPath, "-e", "await Bun.stdin.text()", "a b", ""], {
      env: { MARKER: "x y" },
      stdin: "pipe",
      stdout: "ignore",
    });
    try {
      expect(readMacArguments(proc.pid)).toEqual([
        process.execPath,
        "-e",
        "await Bun.stdin.text()",
        "a b",
        "",
      ]);
      expect(readMacEnvironment(proc.pid)).toBe("MARKER=x y");
    } finally {
      await proc.stdin.end();
      await proc.exited;
    }
  });

  test("falls back to `ps` for a process of another user", async () => {
    expect(readMacArguments(1)).toBeNull();
    const first = (await listAllProcesses()).filter(({ pid }) => pid === 1);
    const details = (await readProcessDetails(first)).get(1);
    expect(details).toMatchObject({ name: "launchd", command: "/sbin/launchd" });
    expect(details?.psCpuSeconds).toBeGreaterThan(0);
  });
});
