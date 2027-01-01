/**
 * Brings a text color to a minimum contrast with its background, as xterm.js 6.0.0 does
 * (src/common/Color.ts), but for one change: a color that cannot reach the ratio in its own
 * direction goes all the way to white or black in the other, instead of stopping at a grey.
 *
 * Copyright (c) 2019 The xterm.js authors. All rights reserved. MIT, see LICENSE.
 */

/** The contrast of white on black. */
const HIGHEST_CONTRAST = 21;

const channelLuminance = (channel: number): number => {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

function luminance(color: number): number {
  return (
    channelLuminance((color >> 16) & 0xff) * 0.2126 +
    channelLuminance((color >> 8) & 0xff) * 0.7152 +
    channelLuminance(color & 0xff) * 0.0722
  );
}

const contrast = (a: number, b: number): number =>
  a < b ? (b + 0.05) / (a + 0.05) : (a + 0.05) / (b + 0.05);

/** Move every channel of `color` a tenth of its way to 0 or 255 until the contrast is reached. */
function shift(background: number, color: number, ratio: number, towardWhite: boolean): number {
  const behind = luminance(background);
  let shifted = color;
  const end = towardWhite ? 0xffffff : 0;
  while (contrast(luminance(shifted), behind) < ratio && shifted !== end) {
    let next = 0;
    for (const bits of [16, 8, 0]) {
      const channel = (shifted >> bits) & 0xff;
      const moved = towardWhite
        ? Math.min(0xff, channel + Math.ceil((255 - channel) * 0.1))
        : channel - Math.ceil(channel * 0.1);
      next |= moved << bits;
    }
    shifted = next;
  }
  return shifted;
}

/** `color`, or one like it that has at least `ratio` contrast with `background` where any can. */
export function withContrast(background: number, color: number, ratio: number): number {
  const behind = luminance(background);
  const own = luminance(color);
  if (contrast(behind, own) >= ratio) return color;
  const towardWhite = own >= behind;
  const nearer = shift(background, color, ratio, towardWhite);
  const reached = contrast(behind, luminance(nearer));
  if (reached >= ratio) return nearer;
  const farther = shift(background, color, HIGHEST_CONTRAST, !towardWhite);
  return reached > contrast(behind, luminance(farther)) ? nearer : farther;
}
