/**
 * Opens terminals every way there is and checks what each shows first: text, wrapped for its panel's
 * own size, with nothing said of an error that there is not.
 *
 *   bun scripts/bench-terminal/openings.ts
 */
import type { PageProbe } from "./page-probe";
import { PanelUser } from "./panel-user";
import { Rig } from "./rig";
import { type Modifier, TerminalUser } from "./user-input";
import type { WorkerProbe } from "./worker-probe";

declare const benchProbe: PageProbe & WorkerProbe;

const window = { width: 1300, height: 800 };
let failures = 0;

let rig = await Rig.start({ path: "screens", instance: 3034, window });
try {
  const ratio = await rig.page.evaluate(() => devicePixelRatio);
  const cellOf = () =>
    rig.drawing.waitFor((dpr) => benchProbe.cellSize(dpr), [ratio], { what: "the font" });
  const cell = await cellOf();

  /** Run `open`, and return the terminal that is new after it. */
  const opened = async (open: () => Promise<unknown>): Promise<string> => {
    const before = new Set(Object.keys((await rig.host.stats()).sessions));
    await open();
    const deadline = performance.now() + 20_000;
    for (;;) {
      const now = Object.keys((await rig.host.stats()).sessions).find((id) => !before.has(id));
      if (now) return now;
      if (performance.now() > deadline) throw new Error("No terminal was opened");
      await Bun.sleep(20);
    }
  };
  const check = async (how: string, id: string): Promise<void> => {
    const problems: string[] = [];
    const first = await rig.drawing
      .waitFor((terminal) => benchProbe.firstPicture(terminal), [id], {
        timeoutMs: 5000,
        what: "its first picture",
      })
      .catch((error: unknown) => void problems.push(String(error)));
    await Bun.sleep(600);
    const room = await rig.page.evaluate(
      (terminal, of) => benchProbe.roomIn(terminal, of),
      id,
      cell,
    );
    const { cols, rows, resizes } = (await rig.host.stats()).sessions[id]!;
    // A new group opens out of the one it splits: its panel has that one's size for a moment.
    if (first && first.size !== first.panel) {
      problems.push(`first drawn at ${first.size} in a panel for ${first.panel}`);
    }
    if (`${cols}x${rows}` !== room) problems.push(`the program has ${cols}x${rows}, not ${room}`);
    if (first && !first.text.includes("bench $")) problems.push(`first showed "${first.text}"`);
    const messages = await rig.page.evaluate(() => benchProbe.terminalMessages());
    if (messages.length) problems.push(`it said ${messages.join(", ")}`);
    console.log(
      `${problems.length ? "FAIL" : "ok  "}  ${how}: ${room}, first ${first?.size}, ${resizes} resizes`,
    );
    for (const problem of problems) console.log(`    ${problem}`);
    if (problems.length) failures++;
  };
  const [coldly] = (await rig.terminalIds()) as [string];
  await check("the first after a cold launch", coldly);

  const user = () => new TerminalUser(rig, coldly, cell);
  const press =
    (...keys: [key: string, modifiers?: Modifier[]][]) =>
    async () => {
      for (const [key, modifiers] of keys) await user().key(key, modifiers);
    };
  await rig.focus(coldly);
  await check("a new tab, with the keyboard", await opened(press(["t", ["meta"]])));
  await check("a split to the right", await opened(press(["\\", ["meta"]], ["ArrowRight"])));
  await check("a split below", await opened(press(["\\", ["meta"]], ["ArrowDown"])));
  const fromOutside = (focus: boolean) => () =>
    rig.post("/api/open", {
      terminal: { cwd: rig.worktreePath, command: "echo from outside" },
      pinWtPath: rig.worktreePath,
      focus,
    });
  await check("the CLI with a command", await opened(fromOutside(true)));
  // Opened behind the tab on screen, and looked at later.
  const behind = await opened(fromOutside(false));
  await Bun.sleep(1500);
  await new PanelUser(rig).clickTab(behind);
  await check("the CLI, in a tab behind another that is shown later", behind);

  const shown = await rig.page.evaluate(() => benchProbe.shownTerminals());
  rig = await rig.relaunch();
  await cellOf();
  for (const id of shown) {
    await new PanelUser(rig).clickTab(id);
    await check("restored at launch", id);
  }
} finally {
  await rig.stop();
}
console.log(failures ? `${failures} ways fail.` : "Every terminal fills its panel from the start.");
process.exit(failures ? 1 : 0);
