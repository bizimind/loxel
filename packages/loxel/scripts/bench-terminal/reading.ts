/**
 * Scrolls up in a terminal and reads while its program goes on printing: in every frame the window
 * presents meanwhile the same lines are in the same place, until the scrollback limit takes them.
 *
 *   bun scripts/bench-terminal/reading.ts
 */
import { FrameRecorder, PATTERN_COLORS } from "./frames";
import type { PageProbe } from "./page-probe";
import { lineOfCells, patternLine } from "./pattern";
import { Rig } from "./rig";
import { TerminalUser } from "./user-input";
import type { WorkerProbe } from "./worker-probe";

declare const benchProbe: PageProbe & WorkerProbe;

const SCROLLBACK = 1000;
const WIDTH = 40;
let failures = 0;
const rig = await Rig.start({
  path: "screens",
  instance: 3037,
  window: { width: 900, height: 700 },
  scrollbackLines: SCROLLBACK,
});
try {
  const [id] = (await rig.terminalIds()) as [string];
  const ratio = await rig.page.evaluate(() => devicePixelRatio);
  const cell = await rig.drawing.waitFor((dpr) => benchProbe.cellSize(dpr), [ratio], {
    what: "the font",
  });
  const cells = [{ width: cell.width * ratio, height: cell.height * ratio, scrollbar: 14 * ratio }];
  const user = new TerminalUser(rig, id, cell);
  await user.print(`${PATTERN_COLORS}\x1b[2J\x1b[3J\x1b[H`);
  // Line numbers go up to 255 and start over.
  let printed = 0;
  const print = async (count: number) => {
    const lines = Array.from({ length: count }, () => patternLine(printed++ % 256, WIDTH));
    await user.print(lines.map((line) => `${line}\r\n`).join(""));
  };
  await print(500);
  const recorder = await FrameRecorder.start(rig, [id]);
  await rig.focus(id);
  await Bun.sleep(300);
  await user.wheel({ column: 5, row: 5 }, -2000);
  // The scrollbar is over some cells for a while.
  await Bun.sleep(1500);

  const check = async (what: string, bursts: number, size: number, isTrimmed: boolean) => {
    const { frames } = await recorder.record(
      cells,
      async () => {
        for (let burst = 0; burst < bursts; burst++) {
          await print(size);
          await Bun.sleep(16);
        }
      },
      () => Bun.sleep(300),
    );
    const views = frames.map(({ terminals }) =>
      (terminals[0]?.rows ?? []).map((row) => lineOfCells(row) ?? -1),
    );
    const first = views[0] ?? [];
    const moved = views.filter((view) => view.join() !== first.join()).length;
    const isRead = first.filter((line) => line >= 0).length > first.length - 2;
    const isRight = isRead && (isTrimmed ? moved > 0 : moved === 0);
    console.log(
      `${isRight ? "ok  " : "FAIL"}  ${what}: lines ${first[0]} to ${first.at(-1)} first, moved in ${moved} of ${views.length} frames`,
    );
    if (!isRight) failures++;
  };
  await check("output a line at a time", 60, 1, false);
  await check("output in bursts longer than the screen", 6, 60, false);
  await check("output past the scrollback limit", 20, 60, true);
  await recorder.stop();
} finally {
  await rig.stop();
}
console.log(failures ? `${failures} failed.` : "What is being read stays where it is.");
process.exit(failures ? 1 : 0);
