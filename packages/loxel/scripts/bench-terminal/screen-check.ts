/** Compares what a terminal shows with what its host's emulator holds. */
import type { PageProbe } from "./page-probe";
import type { Rig } from "./rig";
import type { WorkerProbe } from "./worker-probe";

declare const benchProbe: PageProbe & WorkerProbe;

/** Whether a terminal's picture holds nothing but its background. */
export async function isBlank(rig: Rig, id: string): Promise<boolean> {
  const picture = await rig.capture(id);
  return rig.page.evaluate(async (data) => {
    const response = await fetch(`data:image/png;base64,${data}`);
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const pixels = new Uint32Array(ctx.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer);
    return pixels.every((pixel) => pixel === pixels[0]);
  }, picture);
}

/** What is wrong with terminal `id` in the window of `rig`; null when it shows its host's screen. */
async function problemWith(rig: Rig, id: string): Promise<string | null> {
  const [host] = await rig.host.screens([id]);
  const view = await rig.drawing.evaluate((terminal) => benchProbe.viewState(terminal), id);
  if (!view) return "has no view";
  if (!view.isDrawn) return `is not drawn: ${view.why}`;
  const wanted = host!.rows.map((row) => row.trimEnd());
  const shown = view.rows.map((row) => row.trimEnd());
  if (shown.length !== wanted.length) return `has ${shown.length} rows, not ${wanted.length}`;
  const row = shown.findIndex((text, index) => text !== wanted[index]);
  if (row >= 0) return `row ${row} is "${shown[row]}", not "${wanted[row]}"`;
  return (await isBlank(rig, id)) ? "is blank" : null;
}

/** Stop the programs, and wait until each of `ids`, all on screen, shows what it should. */
export async function expectRight(
  rig: Rig,
  ids: readonly string[],
  withinMs = 25_000,
): Promise<void> {
  await rig.host.play(ids, null);
  await rig.host.emit(ids, `\x1b[?2026l\r\nchecked ${crypto.randomUUID()}`);
  const deadline = performance.now() + withinMs;
  for (const id of ids) {
    for (;;) {
      const problem = await problemWith(rig, id).catch((error: unknown) => String(error));
      if (problem === null) break;
      if (performance.now() > deadline) throw new Error(`Terminal ${id.slice(0, 8)} ${problem}`);
      await Bun.sleep(100);
    }
  }
}
