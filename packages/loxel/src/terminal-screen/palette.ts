/** A terminal's colors: the ones a theme sets, and the rest of the 256-color palette. */
import { z } from "zod";

/** The colors a program is told when it asks: the ones it is shown in, as 0xRRGGBB. */
export const TerminalColorsSchema = z.object({
  foreground: z.number().int(),
  background: z.number().int(),
  cursor: z.number().int(),
  /** The first 16 of the palette. */
  ansi: z.array(z.number().int()).length(16).readonly(),
});
export type TerminalColors = z.infer<typeof TerminalColorsSchema>;

const CUBE_LEVELS = [0, 0x5f, 0x87, 0xaf, 0xd7, 0xff];

/** Color `index` of the palette as 0xRRGGBB: a theme's 16, then the cube and the greys. */
export function paletteColor(index: number, ansi: readonly number[]): number {
  if (index < 16) return ansi[index] ?? 0;
  if (index < 232) {
    const place = index - 16;
    const red = CUBE_LEVELS[Math.floor(place / 36)]!;
    const green = CUBE_LEVELS[Math.floor(place / 6) % 6]!;
    const blue = CUBE_LEVELS[place % 6]!;
    return (red << 16) | (green << 8) | blue;
  }
  const grey = 8 + (index - 232) * 10;
  return (grey << 16) | (grey << 8) | grey;
}
