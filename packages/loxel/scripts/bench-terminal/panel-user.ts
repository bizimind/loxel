/** What a user does to panels and tabs, with real keys and a real pointer. */
import type { PageProbe } from "./page-probe";
import type { Rig } from "./rig";
import { holdModifiers, type Modifier, pressKey, releaseModifiers } from "./user-input";

declare const benchProbe: PageProbe;

interface Point {
  x: number;
  y: number;
}

/**
 * How long the pointer rests on what it came for before it presses, and modifiers are down before
 * the key they are for: less than people take.
 */
const AIM_MS = 60;

export class PanelUser {
  private at: Point = { x: 0, y: 0 };

  constructor(private readonly rig: Rig) {}

  press(key: string, modifiers: readonly Modifier[] = []): Promise<void> {
    return pressKey(this.rig, key, modifiers);
  }

  private mouse(type: string, isHeld: boolean): Promise<unknown> {
    const isMove = type === "mouseMoved";
    return this.rig.page.send("Input.dispatchMouseEvent", {
      type,
      ...this.at,
      button: isHeld || !isMove ? "left" : "none",
      buttons: isHeld ? 1 : 0,
      clickCount: isMove ? 0 : 1,
    });
  }

  /** Click the tab of terminal `id`, or of the empty panel under that ID. */
  async clickTab(id: string): Promise<void> {
    await this.rig.page.waitFor(() => !benchProbe.isMoving(), [], { what: "the layout to rest" });
    this.at = await this.rig.page.evaluate((terminal) => benchProbe.tabOf(terminal), id);
    await this.mouse("mouseMoved", false);
    // Nobody presses in the millisecond that the pointer arrives.
    await Bun.sleep(AIM_MS);
    await this.click();
  }

  /** Go to the next tab of the group in use. */
  async nextTab(): Promise<void> {
    await holdModifiers(this.rig, ["meta", "shift"]);
    await Bun.sleep(AIM_MS);
    await this.press("]", ["meta", "shift"]);
    await releaseModifiers(this.rig, ["meta", "shift"]);
  }

  private async click(): Promise<void> {
    await this.mouse("mouseMoved", false);
    await this.mouse("mousePressed", true);
    await this.mouse("mouseReleased", false);
  }

  /** Click a terminal's tab and then the terminal, and wait until it has the keyboard. */
  async pick(id: string): Promise<void> {
    const { page } = this.rig;
    await this.clickTab(id);
    // Nobody clicks in a terminal that is not there yet.
    await page.waitFor(
      (terminal) => benchProbe.isInFront(terminal) && !benchProbe.isMoving(),
      [id],
      { what: "the terminal to come to the front" },
    );
    this.at = await page.evaluate((terminal) => benchProbe.centerOf(terminal), id);
    await this.click();
    await page.waitFor((terminal) => benchProbe.hasFocus(terminal), [id], {
      what: "the keyboard to follow",
    });
  }

  /** Drag the border at the right of terminal `id` by so many CSS pixels, in `steps`. */
  async dragBorder(id: string, by: number, steps: number): Promise<void> {
    const from = await this.rig.page.evaluate((terminal) => benchProbe.sashBeside(terminal), id);
    this.at = from;
    await this.mouse("mouseMoved", false);
    await this.mouse("mousePressed", true);
    for (let step = 1; step <= steps; step++) {
      this.at = { x: Math.round(from.x + (by * step) / steps), y: from.y };
      await this.mouse("mouseMoved", true);
      await Bun.sleep(8);
    }
    await this.mouse("mouseReleased", false);
  }

  /** Maximize the group with the keyboard, or restore it. */
  toggleMaximized = (): Promise<void> => this.press("Enter", ["ctrl", "shift"]);
  closeTab = (): Promise<void> => this.press("w", ["meta"]);

  /** A terminal beside the one in use, or, with `isMove`, the tab in use moved there. */
  async split(towards: "Right" | "Down", isMove = false): Promise<void> {
    await this.press("\\", ["meta"]);
    await this.press(`Arrow${towards}`, isMove ? ["shift"] : []);
  }

  /** The tab in use, moved to the group next to its own. */
  moveTab = (towards: "Left" | "Right" | "Up" | "Down"): Promise<void> =>
    this.press(`Arrow${towards}`, ["ctrl", "meta"]);

  /** A new terminal in the group in use, which gets this ID. */
  async newTerminal(id: string): Promise<void> {
    await this.rig.page.evaluate((next) => benchProbe.nameNext(next), id);
    await this.press("t", ["meta"]);
  }

  /** Click a worktree in the sidebar. */
  async showWorktree(worktreePath: string): Promise<void> {
    this.at = await this.rig.page.evaluate((path) => benchProbe.worktreeEntry(path), worktreePath);
    await this.click();
  }
}
