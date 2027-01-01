/** Finds which source file a position in a bundled script came from. */

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const DIGITS = new Map(BASE64.split("").map((char, digit) => [char, digit]));

interface Segment {
  column: number;
  source: number;
}

export class SourceMap {
  private readonly lines: Segment[][];
  private readonly sources: string[];

  constructor(json: string) {
    const map = JSON.parse(json) as { mappings: string; sources: string[] };
    this.sources = map.sources;
    let source = 0;
    this.lines = map.mappings.split(";").map((line) => {
      let column = 0;
      return line.split(",").flatMap((segment) => {
        const fields = decodeVlq(segment);
        if (fields.length < 4) return [];
        column += fields[0]!;
        source += fields[1]!;
        return [{ column, source }];
      });
    });
  }

  /** The source of a zero-based position, or null when the bundler made it up. */
  sourceAt(line: number, column: number): string | null {
    const segments = this.lines[line];
    if (!segments?.length) return null;
    let low = 0;
    let high = segments.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (segments[middle]!.column <= column) low = middle;
      else high = middle - 1;
    }
    const segment = segments[low]!;
    return segment.column <= column ? (this.sources[segment.source] ?? null) : null;
  }
}

function decodeVlq(text: string): number[] {
  const fields: number[] = [];
  let value = 0;
  let shift = 0;
  for (const char of text) {
    const digit = DIGITS.get(char) ?? 0;
    value += (digit & 31) * 2 ** shift;
    if (digit & 32) {
      shift += 5;
      continue;
    }
    fields.push(value & 1 ? -Math.floor(value / 2) : Math.floor(value / 2));
    value = 0;
    shift = 0;
  }
  return fields;
}
