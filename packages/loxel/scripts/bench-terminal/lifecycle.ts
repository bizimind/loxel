/**
 * Puts terminals through what happens to them in a day, and through what goes wrong: storms of
 * switching, moves and resizes while programs print, two windows, a killed server, a lost GPU, a dead
 * render worker. After each, every terminal on screen has to show what its host's emulator holds.
 *
 *   bun scripts/bench-terminal/lifecycle.ts [--only <part of a case's name>]
 */
import { parseArgs } from "node:util";

import { demoServerAnswers } from "../demo/demo-app";
import type { PageProbe } from "./page-probe";
import { PanelUser } from "./panel-user";
import { Rig, type RigOptions } from "./rig";
import { playAgents } from "./scenarios";
import { expectRight, isBlank } from "./screen-check";
import type { WorkerProbe } from "./worker-probe";

declare const benchProbe: PageProbe & WorkerProbe;

const { values } = parseArgs({ options: { only: { type: "string" } } });

/** How long terminals may take to be right again. */
const RECOVERY_MS = 25_000;

/** Show each of `ids`, tabs of one group, and check it. */
async function expectTabsRight(rig: Rig, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await new PanelUser(rig).clickTab(id);
    await expectRight(rig, [id]);
  }
}

/** A key pressed in terminal `id` has to reach its program and come back. */
async function expectTyping(rig: Rig, id: string): Promise<void> {
  await rig.host.emit([id], "\x1bc");
  await rig.host.echo([id], true);
  await rig.focus(id);
  await rig.untilShown(id, "qx", async () => {
    for (const key of "qx") await rig.press(key);
  });
  await rig.host.echo([id], false);
}

/** Resize the app's first window, or its second. */
const resizeWindow = (rig: Rig, index: number, width: number, height: number) =>
  rig.app.main.evaluate(
    ({ BrowserWindow }, which, size) => {
      const windows = BrowserWindow.getAllWindows().toSorted((one, other) => one.id - other.id);
      windows[which]!.setContentSize(size.width, size.height);
    },
    index,
    { width, height },
  );

const random = (below: number) => Math.floor(Math.random() * below);
async function gridOf(rig: Rig, columns: number, rows: number): Promise<string[]> {
  const ids = await rig.open(columns * rows, { columns });
  await rig.page.evaluate((keep) => benchProbe.closeAll(keep), ids);
  await playAgents(rig, ids);
  await Bun.sleep(1000);
  return ids;
}

interface Case {
  name: string;
  options?: Partial<RigOptions>;
  run: (rig: Rig) => Promise<void>;
}

const LIFE: Case[] = [
  {
    name: "a storm of switching between busy tabs",
    run: async (rig) => {
      const ids = await rig.open(6);
      await playAgents(rig, ids);
      const user = new PanelUser(rig);
      for (let turn = 0; turn < 250; turn++) {
        await user.clickTab(ids[random(ids.length)]!);
        if (turn % 3 === 0) await Bun.sleep(random(40));
      }
      await expectTabsRight(rig, ids);
    },
  },
  {
    name: "tabs shown again after their canvas was let go",
    run: async (rig) => {
      const ids = await rig.open(3);
      await expectTabsRight(rig, ids);
      await playAgents(rig, ids);
      await new PanelUser(rig).clickTab(ids[0]!);
      await Bun.sleep(11_500);
      await expectTabsRight(rig, ids);
      await expectTyping(rig, ids[1]!);
    },
  },
  {
    name: "moves, drags and maximizing while programs print",
    run: async (rig) => {
      const ids = await gridOf(rig, 3, 2);
      const user = new PanelUser(rig);
      await user.dragBorder(ids[1]!, 60, 20);
      for (let move = 0; move < 20; move++) {
        await user.pick(ids[random(6)]!);
        if (random(3) === 0) await user.split(random(2) ? "Right" : "Down", true);
        else await user.moveTab((["Left", "Right", "Up", "Down"] as const)[random(4)]!);
        await Bun.sleep(random(120));
      }
      for (const id of ids) {
        await user.pick(id);
        await user.toggleMaximized();
        await Bun.sleep(random(200));
        await user.toggleMaximized();
        await Bun.sleep(random(100));
      }
      await expectTabsRight(rig, ids);
    },
  },
  {
    name: "worktrees switched while programs print",
    run: async (rig) => {
      const ids = await gridOf(rig, 2, 2);
      const second = await rig.addWorktree();
      await Bun.sleep(1000);
      const { sessions } = await rig.host.stats();
      await playAgents(rig, Object.keys(sessions));
      for (let turn = 0; turn < 14; turn++) {
        await rig.showWorktree(turn % 2 ? second : rig.worktreePath);
        await Bun.sleep(100 + random(400));
      }
      await rig.showWorktree(rig.worktreePath);
      await rig.page.waitFor((path) => benchProbe.shownWorktree() === path, [rig.worktreePath]);
      // Showing a worktree this way opens tabs, which cover some of these.
      await expectTabsRight(rig, ids);
    },
  },
  {
    name: "two windows on one terminal",
    run: async (rig) => {
      const [id = ""] = await rig.terminalIds();
      await playAgents(rig, [id]);
      const other = await rig.secondWindow();
      await rig.app.main.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 700);
      });
      await other.page.evaluate((ids, options) => benchProbe.open(ids, options), [id], {
        worktreePath: rig.worktreePath,
      });
      await other.focus(id);
      await Bun.sleep(1000);
      await expectRight(rig, [id]);
      await expectRight(other, [id]);
      await expectTyping(other, id);
      const inOther = (await rig.host.stats()).sessions[id]!;
      await expectTyping(rig, id);
      const inFirst = (await rig.host.stats()).sessions[id]!;
      if (inOther.cols === inFirst.cols) throw new Error("The window in use did not set the size");
      await expectRight(other, [id]);
      await expectRight(rig, [id]);
      // The window not in use changes its own size: the terminal keeps the other's.
      await resizeWindow(rig, 1, 900, 600);
      await Bun.sleep(500);
      const { resizes } = (await rig.host.stats()).sessions[id]!;
      if (resizes !== inFirst.resizes) throw new Error("A window not in use took the size over");
      await resizeWindow(rig, 0, 1200, 800);
      await Bun.sleep(500);
      if ((await rig.host.stats()).sessions[id]!.resizes === resizes) {
        throw new Error("The window in use did not resize the terminal");
      }
      await expectRight(other, [id]);
      await expectRight(rig, [id]);
    },
  },
  {
    name: "a killed server",
    run: async (rig) => {
      const ids = await gridOf(rig, 2, 2);
      process.kill(await rig.serverPid(), "SIGKILL");
      await Bun.sleep(500);
      const deadline = performance.now() + RECOVERY_MS;
      while (!(await demoServerAnswers(rig.options.instance))) {
        if (performance.now() > deadline) throw new Error("The server did not come back");
        await Bun.sleep(100);
      }
      await expectRight(rig, ids);
      // The app's own connection comes back with a pause of its own.
      await Bun.sleep(2000);
      await expectTyping(rig, ids[0]!);
    },
  },
  {
    name: "a terminal whose program ends, and a host that dies",
    run: async (rig) => {
      const [one = "", other = ""] = await gridOf(rig, 2, 1);
      await rig.host.play([one], null);
      await rig.host.emit([one], "\x1bclast words");
      await rig.host.end([one], 3);
      const says = (id: string, text: string) =>
        rig.page.waitFor(
          (terminal, wanted) =>
            document
              .querySelector(`[data-terminal-id="${terminal}"]`)
              ?.textContent?.includes(wanted),
          [id, text],
          { what: `"${text}"` },
        );
      await says(one, "Process exited with code 3");
      const view = await rig.drawing.evaluate((id) => benchProbe.viewState(id), one);
      if (!view?.rows.includes("last words")) throw new Error("The last output is not shown");
      rig.host.process.kill("SIGKILL");
      await says(other, "terminal host stopped unexpectedly");
      if (await isBlank(rig, other)) throw new Error("The last screen is gone");
    },
  },
];

/** Renderer's parts that only break in tests. */
interface Breakable {
  terminalRenderer: {
    backend: { device?: GPUDevice; gl?: WebGL2RenderingContext } | null;
    atlas: { table: Uint32Array; isFull: boolean };
    stats: { created: number };
  };
}

const FAULTS: Case[] = [
  {
    name: "a lost GPU device, three times",
    run: async (rig) => {
      const ids = await gridOf(rig, 2, 2);
      for (let loss = 0; loss < 3; loss++) {
        await rig.drawing.evaluate(() => {
          const { backend } = (globalThis as unknown as Breakable).terminalRenderer;
          if (!backend?.device) throw new Error("There is no WebGPU device to lose");
          backend.device.destroy();
        });
        await Bun.sleep(700);
      }
      await expectRight(rig, ids);
      await expectTyping(rig, ids[0]!);
    },
  },
  {
    name: "a killed GPU process",
    run: async (rig) => {
      const ids = await gridOf(rig, 2, 2);
      await rig.app.main.evaluate(({ app }) => {
        const gpu = app.getAppMetrics().find(({ type }) => type === "GPU");
        if (!gpu) throw new Error("There is no GPU process");
        process.kill(gpu.pid, "SIGKILL");
      });
      await Bun.sleep(1500);
      await expectRight(rig, ids);
      await expectTyping(rig, ids[0]!);
    },
  },
  {
    name: "a lost WebGL2 context",
    options: { switches: ["--disable-features=WebGPUService,WebGPU", "--disable-webgpu"] },
    run: async (rig) => {
      const ids = await gridOf(rig, 2, 2);
      for (let loss = 0; loss < 3; loss++) {
        await rig.drawing.evaluate(() => {
          const { backend } = (globalThis as unknown as Breakable).terminalRenderer;
          if (!backend?.gl) throw new Error("There is no WebGL2 context to lose");
          backend.gl.getExtension("WEBGL_lose_context")!.loseContext();
        });
        await Bun.sleep(700);
      }
      await expectRight(rig, ids);
      await expectTyping(rig, ids[0]!);
    },
  },
  {
    name: "a render worker that dies",
    run: async (rig) => {
      const ids = await gridOf(rig, 2, 2);
      void rig.drawing.evaluate(() => globalThis.close()).catch(() => {});
      // Missing answers give it away.
      await Bun.sleep(9000);
      await expectRight(rig, ids);
      await expectTyping(rig, ids[0]!);
    },
  },
  {
    name: "a terminal host that hangs for a while",
    run: async (rig) => {
      const ids = await gridOf(rig, 2, 2);
      rig.host.process.kill("SIGSTOP");
      await Bun.sleep(4000);
      rig.host.process.kill("SIGCONT");
      await expectRight(rig, ids);
      await expectTyping(rig, ids[0]!);
    },
  },
  {
    name: "floods of output",
    run: async (rig) => {
      const ids = await gridOf(rig, 2, 2);
      await rig.host.play(ids, { recording: "flood", speed: 4, loop: true });
      await Bun.sleep(5000);
      await expectRight(rig, ids);
      await expectTyping(rig, ids[0]!);
    },
  },
  {
    name: "more glyphs than the atlas holds",
    run: async (rig) => {
      const [id = ""] = await rig.terminalIds();
      const { cols, rows } = (await rig.host.stats()).sessions[id]!;
      const perScreen = (rows - 1) * Math.floor(cols / 2);
      let made = 0;
      for (const style of ["", "\x1b[1m", "\x1b[31m", "\x1b[1;31m"]) {
        for (let from = 0x4e00; from < 0x9f00; from += perScreen) {
          const text = Array.from({ length: perScreen }, (_, index) =>
            String.fromCodePoint(Math.min(0x9fff, from + index)),
          ).join("");
          const mark = `SCREEN-${++made}-`;
          await rig.untilShown(id, mark, () =>
            rig.host.emit([id], `\x1b[2J\x1b[H${style}${text}\x1b[0m\r\n${mark}`),
          );
        }
      }
      await expectRight(rig, [id]);
      await rig.host.emit([id], "\x1bc");
      await expectTyping(rig, id);
    },
  },
];

const cases = [...LIFE, ...FAULTS].filter(({ name }) => !values.only || name.includes(values.only));
const total = cases.length;
let failures = 0;
/** Cases run at once. */
const LANES = 3;
await Promise.all(
  Array.from({ length: LANES }, async (_, lane) => {
    for (let next = cases.shift(); next; next = cases.shift()) {
      const { name, options, run } = next;
      const startedAt = performance.now();
      let problem: string | null = null;
      const rig = await Rig.start({
        path: "screens",
        instance: 3040 + lane,
        window: { width: 1400, height: 900 },
        ...options,
      }).catch((error: unknown) => {
        problem = `The app did not start: ${String(error)}`;
        return null;
      });
      try {
        await Bun.sleep(1000);
        if (rig) await run(rig);
      } catch (error) {
        problem = String(error);
      } finally {
        await rig?.stop();
      }
      if (problem) failures++;
      const seconds = ((performance.now() - startedAt) / 1000).toFixed(0);
      console.log(`${problem ? "FAIL" : "ok  "}  ${name} (${seconds} s)`);
      if (problem) console.log(`    ${problem}`);
    }
  }),
);
console.log(failures === 0 ? `All ${total} cases pass.` : `${failures} of ${total} cases fail.`);
process.exit(failures === 0 ? 0 : 1);
