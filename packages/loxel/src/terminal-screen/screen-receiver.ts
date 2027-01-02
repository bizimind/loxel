/** The renderer's end of one subscription: the screen it has, kept current by the frames it gets. */
import { type DecodedFrame, decodeFrame, ScreenMismatchError } from "./screen-frame";
import type { ScreenState } from "./screen-model";

export class ScreenReceiver {
  screen: ScreenState | null = null;
  /**
   * The screen the host was told of last. Frames it sent before it heard may still move `screen` on,
   * and the first one after starts from this.
   */
  private announced: ScreenState | null = null;
  /** Set once a frame did not fit: frames are dropped until a whole screen comes. */
  private needsWhole = false;

  get version(): number | null {
    return this.screen?.version ?? null;
  }

  /** The version to tell the host this side has, when asking for frames again. */
  announce(): number | null {
    this.announced = this.screen;
    return this.version;
  }

  /**
   * Apply a frame. Null when it does not fit the screen held: the host has to be asked to start
   * over, once, which `onMismatch` does.
   */
  receive(
    message: Uint8Array,
    onMismatch: (error: ScreenMismatchError) => void,
  ): DecodedFrame | null {
    try {
      const frame = decodeFrame(message, this.screen, this.announced);
      if (this.needsWhole && !frame.isWhole) return null;
      this.needsWhole = false;
      this.screen = frame.state;
      return frame;
    } catch (error) {
      // One that cannot be read is of no more use than one for another screen.
      if (!this.needsWhole) {
        onMismatch(
          error instanceof ScreenMismatchError ? error : new ScreenMismatchError(String(error)),
        );
      }
      this.needsWhole = true;
      this.screen = null;
      this.announced = null;
      return null;
    }
  }

  /** Let the screen go, to save its memory while nobody looks. */
  release(): void {
    this.screen = null;
    this.announced = null;
    this.needsWhole = false;
  }
}
