/** The lines of a terminal's history a view has fetched, by number: what is on screen, and around it. */
import type { HistoryPage } from "@/terminal-screen/screen-frame";
import type { ScreenRow } from "@/terminal-screen/screen-row";

/** Lines asked for at once, at places that are multiples of it. */
const PAGE_LINES = 100;
/** About three screens of a tall terminal each way. */
const MAX_LINES = 2000;

export class LineCache {
  private readonly lines = new Map<number, ScreenRow>();
  /** Pages asked for and not here yet, by their first line, with the request that did. */
  private readonly asked = new Map<number, number>();
  /**
   * Lines as they last were on the screen, before they scrolled into the history. Those the program
   * may have printed on since are only shown until the host's own arrive.
   */
  private readonly lastSeen = new Map<number, { row: ScreenRow; isFinal: boolean }>();
  private generation = -1;

  constructor(private readonly request: (first: number, count: number) => number) {}

  get(line: number): ScreenRow | null {
    return this.lines.get(line) ?? this.lastSeen.get(line)?.row ?? null;
  }

  /** A line that is here as the host has it. */
  getFinal(line: number): ScreenRow | null {
    const seen = this.lastSeen.get(line);
    return this.lines.get(line) ?? (seen?.isFinal ? seen.row : null);
  }

  /** The lines are numbered anew. */
  startOver(generation: number): void {
    this.clear();
    this.generation = generation;
  }

  /** `row` left the screen as line `line`, and is the last of it or may not be. */
  remember(line: number, row: ScreenRow, isFinal = true): void {
    if (!this.lines.has(line)) this.lastSeen.set(line, { row, isFinal });
  }

  /** Let go of the lines before `first` that were only seen. */
  forgetSeen(first: number): void {
    for (const line of this.lastSeen.keys()) {
      // In the order they left the screen.
      if (line >= first) return;
      this.lastSeen.delete(line);
    }
  }

  /** Have the lines from `first` up to `end`, within what the terminal still holds. */
  want(first: number, end: number, generation: number): void {
    if (generation !== this.generation) this.startOver(generation);
    for (let page = Math.floor(first / PAGE_LINES) * PAGE_LINES; page < end; page += PAGE_LINES) {
      if (
        this.asked.has(page) ||
        this.hasPage(Math.max(first, page), Math.min(end, page + PAGE_LINES))
      ) {
        continue;
      }
      this.asked.set(page, this.request(page, PAGE_LINES));
    }
  }

  private hasPage(first: number, end: number): boolean {
    for (let line = first; line < end; line++) if (!this.lines.has(line)) return false;
    return true;
  }

  /** Take in an answer; false for one nobody waits for any more. `keep` is the line looked at. */
  receive(page: HistoryPage, keep: number): boolean {
    let isExpected = false;
    for (const [first, request] of this.asked) {
      if (request !== page.request) continue;
      this.asked.delete(first);
      isExpected = true;
    }
    if (!isExpected || page.generation !== this.generation) return false;
    for (const [index, row] of page.rows.entries()) {
      this.lines.set(page.first + index, row);
      this.lastSeen.delete(page.first + index);
    }
    if (this.lines.size > MAX_LINES) {
      for (const line of this.lines.keys()) {
        if (Math.abs(line - keep) > MAX_LINES / 2) this.lines.delete(line);
      }
    }
    return true;
  }

  clear(): void {
    this.lines.clear();
    this.lastSeen.clear();
    this.asked.clear();
  }

  /** What was asked for will not come. */
  forgetRequests(): void {
    this.asked.clear();
  }
}
