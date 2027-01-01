/**
 * Asks a terminal everything a program can, wherever the terminal is: focused, behind another tab,
 * in two windows, in none. Each answer has to be the one xterm.js's terminal gives when it is
 * focused, and come once.
 *
 *   bun scripts/bench-terminal/answers.ts
 */
import type { PageProbe } from "./page-probe";
import { PanelUser } from "./panel-user";
import { QUERIES } from "./queries";
import { Rig } from "./rig";

declare const benchProbe: PageProbe;

/** How long an answer may take, and a second one after it. */
const ANSWER_MS = 1000;
const AGAIN_MS = 25;
/** Of a question xterm.js leaves without an answer. */
const SILENCE_MS = 60;

type Answers = Record<string, string>;

async function ask(rig: Rig, id: string, expected?: Answers): Promise<Answers> {
  const answers: Answers = {};
  await rig.host.takeInput(id);
  for (const [what, query] of QUERIES) {
    await rig.host.emit([id], `\x1b[5;7H${query}`);
    const isAnswered = expected === undefined || expected[what] !== "";
    const deadline = performance.now() + (isAnswered ? ANSWER_MS : SILENCE_MS);
    let answer = "";
    const limit = expected === undefined ? performance.now() + SILENCE_MS * 3 : deadline;
    while (answer === "" && performance.now() < limit) {
      answer = await rig.host.takeInput(id);
      if (answer === "") await Bun.sleep(3);
    }
    await Bun.sleep(AGAIN_MS);
    answers[what] = answer + (await rig.host.takeInput(id));
  }
  return answers;
}

const window = { width: 1100, height: 700 };
let failures = 0;
async function check(where: string, asked: Rig, id: string, reference: Answers): Promise<void> {
  const { rows } = (await asked.host.stats()).sessions[id]!;
  // The one answer that depends on the terminal's size.
  const scrollRegion = `\x1bP1$r1;${rows}r\x1b\\`;
  const wanted: Answers = { ...reference, "scroll region": scrollRegion };
  const answers = await ask(asked, id, wanted);
  const wrong = QUERIES.filter(([what]) => answers[what] !== wanted[what]);
  console.log(`${wrong.length ? "FAIL" : "ok  "}  ${where}: ${QUERIES.length} questions`);
  for (const [what] of wrong) {
    console.log(
      `    ${what}: ${JSON.stringify(answers[what])}, not ${JSON.stringify(wanted[what])}`,
    );
  }
  if (wrong.length) failures++;
}

const today = await Rig.start({ path: "xterm", instance: 3032, window });
let wanted: Answers;
try {
  const [id] = (await today.terminalIds()) as [string];
  await today.focus(id);
  await Bun.sleep(500);
  wanted = await ask(today, id);
} finally {
  await today.stop();
}
const answered = Object.values(wanted).filter((answer) => answer !== "").length;
console.log(`xterm.js answers ${answered} of ${QUERIES.length} questions.`);
if (answered < 20) throw new Error("xterm.js answered too few: the reference is not to be trusted");

const rig = await Rig.start({ path: "screens", instance: 3033, window });
try {
  const [first] = (await rig.terminalIds()) as [string];
  await rig.focus(first);
  await Bun.sleep(500);
  await check("focused", rig, first, wanted);
  const [beside] = (await rig.open(1, { columns: 2 })) as [string];
  await rig.focus(beside);
  await check("visible, another focused", rig, first, wanted);
  const [other] = (await rig.open(1, { focus: true })) as [string];
  const hidden = beside;
  await new PanelUser(rig).clickTab(other);
  await check("just hidden", rig, hidden, wanted);
  await Bun.sleep(12_000);
  await check("hidden for long", rig, hidden, wanted);
  const second = await rig.secondWindow();
  await Bun.sleep(1000);
  await check("in two windows, used in the first", rig, first, wanted);
  await second.page.evaluate((ids, options) => benchProbe.open(ids, options), [first], {
    worktreePath: rig.worktreePath,
  });
  await Bun.sleep(1000);
  await second.focus(first);
  await second.press("x");
  await Bun.sleep(300);
  await check("in two windows, used in the second", rig, first, wanted);
  await rig.app.main.evaluate(({ BrowserWindow }) => {
    for (const open of BrowserWindow.getAllWindows()) open.destroy();
  });
  await Bun.sleep(1500);
  await check("in no window", rig, first, wanted);
} finally {
  await rig.stop();
}
console.log(failures ? `${failures} places fail.` : "Every question is answered once, everywhere.");
process.exit(failures ? 1 : 0);
