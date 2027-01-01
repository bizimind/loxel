/** What a terminal answers a program that asks for one of its colors (OSC 4, 10, 11 and 12). */
import { paletteColor, type TerminalColors } from "@/terminal-screen/palette";
import { SPECIAL_COLORS } from "@/terminal-screen/screen-model";

const IDENTIFIERS: Record<number, string> = {
  [SPECIAL_COLORS.foreground]: "10",
  [SPECIAL_COLORS.background]: "11",
  [SPECIAL_COLORS.cursor]: "12",
};

/** The answer to a query for color `index`, which the program may have set itself (`override`). */
export function terminalColorReply(
  index: number,
  override: number | undefined,
  colors: TerminalColors,
): string {
  const color = override ?? colorOf(index, colors);
  // Each channel is sent with 16 bits.
  const channels = [color >> 16, color >> 8, color].map((channel) => {
    const hex = (channel & 0xff).toString(16).padStart(2, "0");
    return hex + hex;
  });
  return `\x1b]${IDENTIFIERS[index] ?? `4;${index}`};rgb:${channels.join("/")}\x1b\\`;
}

function colorOf(index: number, colors: TerminalColors): number {
  switch (index) {
    case SPECIAL_COLORS.foreground:
      return colors.foreground;
    case SPECIAL_COLORS.background:
      return colors.background;
    case SPECIAL_COLORS.cursor:
      return colors.cursor;
    default:
      return paletteColor(index, colors.ansi);
  }
}
