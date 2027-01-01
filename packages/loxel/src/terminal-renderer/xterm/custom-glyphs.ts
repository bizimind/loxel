/**
 * The shapes of block, box-drawing, shade and Powerline characters, which terminals draw themselves
 * so that they fill their cells exactly. Taken from xterm.js 6.0.0's WebGL addon
 * (addons/addon-webgl/src/CustomGlyphs.ts); the drawing below is changed to work on an
 * OffscreenCanvas, and block elements get whole-pixel edges.
 *
 * Copyright (c) 2021 The xterm.js authors. All rights reserved. MIT, see LICENSE.
 */

type Context = OffscreenCanvasRenderingContext2D;

interface IBlockVector {
  x: number;
  y: number;
  w: number;
  h: number;
}

const blockElementDefinitions: Record<string, IBlockVector[] | undefined> = {
  // Block elements (0x2580-0x2590)
  "▀": [{ x: 0, y: 0, w: 8, h: 4 }], // UPPER HALF BLOCK
  "▁": [{ x: 0, y: 7, w: 8, h: 1 }], // LOWER ONE EIGHTH BLOCK
  "▂": [{ x: 0, y: 6, w: 8, h: 2 }], // LOWER ONE QUARTER BLOCK
  "▃": [{ x: 0, y: 5, w: 8, h: 3 }], // LOWER THREE EIGHTHS BLOCK
  "▄": [{ x: 0, y: 4, w: 8, h: 4 }], // LOWER HALF BLOCK
  "▅": [{ x: 0, y: 3, w: 8, h: 5 }], // LOWER FIVE EIGHTHS BLOCK
  "▆": [{ x: 0, y: 2, w: 8, h: 6 }], // LOWER THREE QUARTERS BLOCK
  "▇": [{ x: 0, y: 1, w: 8, h: 7 }], // LOWER SEVEN EIGHTHS BLOCK
  "█": [{ x: 0, y: 0, w: 8, h: 8 }], // FULL BLOCK
  "▉": [{ x: 0, y: 0, w: 7, h: 8 }], // LEFT SEVEN EIGHTHS BLOCK
  "▊": [{ x: 0, y: 0, w: 6, h: 8 }], // LEFT THREE QUARTERS BLOCK
  "▋": [{ x: 0, y: 0, w: 5, h: 8 }], // LEFT FIVE EIGHTHS BLOCK
  "▌": [{ x: 0, y: 0, w: 4, h: 8 }], // LEFT HALF BLOCK
  "▍": [{ x: 0, y: 0, w: 3, h: 8 }], // LEFT THREE EIGHTHS BLOCK
  "▎": [{ x: 0, y: 0, w: 2, h: 8 }], // LEFT ONE QUARTER BLOCK
  "▏": [{ x: 0, y: 0, w: 1, h: 8 }], // LEFT ONE EIGHTH BLOCK
  "▐": [{ x: 4, y: 0, w: 4, h: 8 }], // RIGHT HALF BLOCK

  // Block elements (0x2594-0x2595)
  "▔": [{ x: 0, y: 0, w: 8, h: 1 }], // UPPER ONE EIGHTH BLOCK
  "▕": [{ x: 7, y: 0, w: 1, h: 8 }], // RIGHT ONE EIGHTH BLOCK

  // Terminal graphic characters (0x2596-0x259F)
  "▖": [{ x: 0, y: 4, w: 4, h: 4 }], // QUADRANT LOWER LEFT
  "▗": [{ x: 4, y: 4, w: 4, h: 4 }], // QUADRANT LOWER RIGHT
  "▘": [{ x: 0, y: 0, w: 4, h: 4 }], // QUADRANT UPPER LEFT
  "▙": [
    { x: 0, y: 0, w: 4, h: 8 },
    { x: 0, y: 4, w: 8, h: 4 },
  ], // QUADRANT UPPER LEFT AND LOWER LEFT AND LOWER RIGHT
  "▚": [
    { x: 0, y: 0, w: 4, h: 4 },
    { x: 4, y: 4, w: 4, h: 4 },
  ], // QUADRANT UPPER LEFT AND LOWER RIGHT
  "▛": [
    { x: 0, y: 0, w: 4, h: 8 },
    { x: 4, y: 0, w: 4, h: 4 },
  ], // QUADRANT UPPER LEFT AND UPPER RIGHT AND LOWER LEFT
  "▜": [
    { x: 0, y: 0, w: 8, h: 4 },
    { x: 4, y: 0, w: 4, h: 8 },
  ], // QUADRANT UPPER LEFT AND UPPER RIGHT AND LOWER RIGHT
  "▝": [{ x: 4, y: 0, w: 4, h: 4 }], // QUADRANT UPPER RIGHT
  "▞": [
    { x: 4, y: 0, w: 4, h: 4 },
    { x: 0, y: 4, w: 4, h: 4 },
  ], // QUADRANT UPPER RIGHT AND LOWER LEFT
  "▟": [
    { x: 4, y: 0, w: 4, h: 8 },
    { x: 0, y: 4, w: 8, h: 4 },
  ], // QUADRANT UPPER RIGHT AND LOWER LEFT AND LOWER RIGHT

  // VERTICAL ONE EIGHTH BLOCK-2 through VERTICAL ONE EIGHTH BLOCK-7
  "\u{1FB70}": [{ x: 1, y: 0, w: 1, h: 8 }],
  "\u{1FB71}": [{ x: 2, y: 0, w: 1, h: 8 }],
  "\u{1FB72}": [{ x: 3, y: 0, w: 1, h: 8 }],
  "\u{1FB73}": [{ x: 4, y: 0, w: 1, h: 8 }],
  "\u{1FB74}": [{ x: 5, y: 0, w: 1, h: 8 }],
  "\u{1FB75}": [{ x: 6, y: 0, w: 1, h: 8 }],

  // HORIZONTAL ONE EIGHTH BLOCK-2 through HORIZONTAL ONE EIGHTH BLOCK-7
  "\u{1FB76}": [{ x: 0, y: 1, w: 8, h: 1 }],
  "\u{1FB77}": [{ x: 0, y: 2, w: 8, h: 1 }],
  "\u{1FB78}": [{ x: 0, y: 3, w: 8, h: 1 }],
  "\u{1FB79}": [{ x: 0, y: 4, w: 8, h: 1 }],
  "\u{1FB7A}": [{ x: 0, y: 5, w: 8, h: 1 }],
  "\u{1FB7B}": [{ x: 0, y: 6, w: 8, h: 1 }],

  // LEFT AND LOWER ONE EIGHTH BLOCK
  "\u{1FB7C}": [
    { x: 0, y: 0, w: 1, h: 8 },
    { x: 0, y: 7, w: 8, h: 1 },
  ],
  // LEFT AND UPPER ONE EIGHTH BLOCK
  "\u{1FB7D}": [
    { x: 0, y: 0, w: 1, h: 8 },
    { x: 0, y: 0, w: 8, h: 1 },
  ],
  // RIGHT AND UPPER ONE EIGHTH BLOCK
  "\u{1FB7E}": [
    { x: 7, y: 0, w: 1, h: 8 },
    { x: 0, y: 0, w: 8, h: 1 },
  ],
  // RIGHT AND LOWER ONE EIGHTH BLOCK
  "\u{1FB7F}": [
    { x: 7, y: 0, w: 1, h: 8 },
    { x: 0, y: 7, w: 8, h: 1 },
  ],
  // UPPER AND LOWER ONE EIGHTH BLOCK
  "\u{1FB80}": [
    { x: 0, y: 0, w: 8, h: 1 },
    { x: 0, y: 7, w: 8, h: 1 },
  ],
  // HORIZONTAL ONE EIGHTH BLOCK-1358
  "\u{1FB81}": [
    { x: 0, y: 0, w: 8, h: 1 },
    { x: 0, y: 2, w: 8, h: 1 },
    { x: 0, y: 4, w: 8, h: 1 },
    { x: 0, y: 7, w: 8, h: 1 },
  ],

  // UPPER ONE QUARTER BLOCK
  "\u{1FB82}": [{ x: 0, y: 0, w: 8, h: 2 }],
  // UPPER THREE EIGHTHS BLOCK
  "\u{1FB83}": [{ x: 0, y: 0, w: 8, h: 3 }],
  // UPPER FIVE EIGHTHS BLOCK
  "\u{1FB84}": [{ x: 0, y: 0, w: 8, h: 5 }],
  // UPPER THREE QUARTERS BLOCK
  "\u{1FB85}": [{ x: 0, y: 0, w: 8, h: 6 }],
  // UPPER SEVEN EIGHTHS BLOCK
  "\u{1FB86}": [{ x: 0, y: 0, w: 8, h: 7 }],

  // RIGHT ONE QUARTER BLOCK
  "\u{1FB87}": [{ x: 6, y: 0, w: 2, h: 8 }],
  // RIGHT THREE EIGHTHS B0OCK
  "\u{1FB88}": [{ x: 5, y: 0, w: 3, h: 8 }],
  // RIGHT FIVE EIGHTHS BL0CK
  "\u{1FB89}": [{ x: 3, y: 0, w: 5, h: 8 }],
  // RIGHT THREE QUARTERS 0LOCK
  "\u{1FB8A}": [{ x: 2, y: 0, w: 6, h: 8 }],
  // RIGHT SEVEN EIGHTHS B0OCK
  "\u{1FB8B}": [{ x: 1, y: 0, w: 7, h: 8 }],

  // CHECKER BOARD FILL
  "\u{1FB95}": [
    { x: 0, y: 0, w: 2, h: 2 },
    { x: 4, y: 0, w: 2, h: 2 },
    { x: 2, y: 2, w: 2, h: 2 },
    { x: 6, y: 2, w: 2, h: 2 },
    { x: 0, y: 4, w: 2, h: 2 },
    { x: 4, y: 4, w: 2, h: 2 },
    { x: 2, y: 6, w: 2, h: 2 },
    { x: 6, y: 6, w: 2, h: 2 },
  ],
  // INVERSE CHECKER BOARD FILL
  "\u{1FB96}": [
    { x: 2, y: 0, w: 2, h: 2 },
    { x: 6, y: 0, w: 2, h: 2 },
    { x: 0, y: 2, w: 2, h: 2 },
    { x: 4, y: 2, w: 2, h: 2 },
    { x: 2, y: 4, w: 2, h: 2 },
    { x: 6, y: 4, w: 2, h: 2 },
    { x: 0, y: 6, w: 2, h: 2 },
    { x: 4, y: 6, w: 2, h: 2 },
  ],
  // HEAVY HORIZONTAL FILL (upper middle and lower one quarter block)
  "\u{1FB97}": [
    { x: 0, y: 2, w: 8, h: 2 },
    { x: 0, y: 6, w: 8, h: 2 },
  ],
};

type PatternDefinition = number[][];

/**
 * Defines the repeating pattern used by special characters, the pattern is made up of a 2d array of
 * pixel values to be filled (1) or not filled (0).
 */
const patternCharacterDefinitions: { [key: string]: PatternDefinition | undefined } = {
  // Shade characters (0x2591-0x2593)
  "░": [
    // LIGHT SHADE (25%)
    [1, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 0],
  ],
  "▒": [
    // MEDIUM SHADE (50%)
    [1, 0],
    [0, 0],
    [0, 1],
    [0, 0],
  ],
  "▓": [
    // DARK SHADE (75%)
    [0, 1],
    [1, 1],
    [1, 0],
    [1, 1],
  ],
};

enum Shapes {
  /** │ */ TOP_TO_BOTTOM = "M.5,0 L.5,1",
  /** ─ */ LEFT_TO_RIGHT = "M0,.5 L1,.5",

  /** └ */ TOP_TO_RIGHT = "M.5,0 L.5,.5 L1,.5",
  /** ┘ */ TOP_TO_LEFT = "M.5,0 L.5,.5 L0,.5",
  /** ┐ */ LEFT_TO_BOTTOM = "M0,.5 L.5,.5 L.5,1",
  /** ┌ */ RIGHT_TO_BOTTOM = "M0.5,1 L.5,.5 L1,.5",

  /** ╵ */ MIDDLE_TO_TOP = "M.5,.5 L.5,0",
  /** ╴ */ MIDDLE_TO_LEFT = "M.5,.5 L0,.5",
  /** ╶ */ MIDDLE_TO_RIGHT = "M.5,.5 L1,.5",
  /** ╷ */ MIDDLE_TO_BOTTOM = "M.5,.5 L.5,1",

  /** ┴ */ T_TOP = "M0,.5 L1,.5 M.5,.5 L.5,0",
  /** ┤ */ T_LEFT = "M.5,0 L.5,1 M.5,.5 L0,.5",
  /** ├ */ T_RIGHT = "M.5,0 L.5,1 M.5,.5 L1,.5",
  /** ┬ */ T_BOTTOM = "M0,.5 L1,.5 M.5,.5 L.5,1",

  /** ┼ */ CROSS = "M0,.5 L1,.5 M.5,0 L.5,1",

  /** ╌ */ TWO_DASHES_HORIZONTAL = "M.1,.5 L.4,.5 M.6,.5 L.9,.5", // .2 empty, .3 filled
  /** ┄ */ THREE_DASHES_HORIZONTAL = "M.0667,.5 L.2667,.5 M.4,.5 L.6,.5 M.7333,.5 L.9333,.5", // .1333 empty, .2 filled
  /** ┉ */ FOUR_DASHES_HORIZONTAL = "M.05,.5 L.2,.5 M.3,.5 L.45,.5 M.55,.5 L.7,.5 M.8,.5 L.95,.5", // .1 empty, .15 filled
  /** ╎ */ TWO_DASHES_VERTICAL = "M.5,.1 L.5,.4 M.5,.6 L.5,.9",
  /** ┆ */ THREE_DASHES_VERTICAL = "M.5,.0667 L.5,.2667 M.5,.4 L.5,.6 M.5,.7333 L.5,.9333",
  /** ┊ */ FOUR_DASHES_VERTICAL = "M.5,.05 L.5,.2 M.5,.3 L.5,.45 L.5,.55 M.5,.7 L.5,.95",
}

enum Style {
  NORMAL = 1,
  BOLD = 3,
}

/**
 * @param xp The percentage of 15% of the x axis.
 * @param yp The percentage of 15% of the x axis on the y axis.
 */
type DrawFunctionDefinition = (xp: number, yp: number) => string;

/**
 * This contains the definitions of all box drawing characters in the format of SVG paths (ie. the
 * svg d attribute).
 */
const boxDrawingDefinitions: {
  [character: string]: { [fontWeight: number]: string | DrawFunctionDefinition } | undefined;
} = {
  // Uniform normal and bold
  "─": { [Style.NORMAL]: Shapes.LEFT_TO_RIGHT },
  "━": { [Style.BOLD]: Shapes.LEFT_TO_RIGHT },
  "│": { [Style.NORMAL]: Shapes.TOP_TO_BOTTOM },
  "┃": { [Style.BOLD]: Shapes.TOP_TO_BOTTOM },
  "┌": { [Style.NORMAL]: Shapes.RIGHT_TO_BOTTOM },
  "┏": { [Style.BOLD]: Shapes.RIGHT_TO_BOTTOM },
  "┐": { [Style.NORMAL]: Shapes.LEFT_TO_BOTTOM },
  "┓": { [Style.BOLD]: Shapes.LEFT_TO_BOTTOM },
  "└": { [Style.NORMAL]: Shapes.TOP_TO_RIGHT },
  "┗": { [Style.BOLD]: Shapes.TOP_TO_RIGHT },
  "┘": { [Style.NORMAL]: Shapes.TOP_TO_LEFT },
  "┛": { [Style.BOLD]: Shapes.TOP_TO_LEFT },
  "├": { [Style.NORMAL]: Shapes.T_RIGHT },
  "┣": { [Style.BOLD]: Shapes.T_RIGHT },
  "┤": { [Style.NORMAL]: Shapes.T_LEFT },
  "┫": { [Style.BOLD]: Shapes.T_LEFT },
  "┬": { [Style.NORMAL]: Shapes.T_BOTTOM },
  "┳": { [Style.BOLD]: Shapes.T_BOTTOM },
  "┴": { [Style.NORMAL]: Shapes.T_TOP },
  "┻": { [Style.BOLD]: Shapes.T_TOP },
  "┼": { [Style.NORMAL]: Shapes.CROSS },
  "╋": { [Style.BOLD]: Shapes.CROSS },
  "╴": { [Style.NORMAL]: Shapes.MIDDLE_TO_LEFT },
  "╸": { [Style.BOLD]: Shapes.MIDDLE_TO_LEFT },
  "╵": { [Style.NORMAL]: Shapes.MIDDLE_TO_TOP },
  "╹": { [Style.BOLD]: Shapes.MIDDLE_TO_TOP },
  "╶": { [Style.NORMAL]: Shapes.MIDDLE_TO_RIGHT },
  "╺": { [Style.BOLD]: Shapes.MIDDLE_TO_RIGHT },
  "╷": { [Style.NORMAL]: Shapes.MIDDLE_TO_BOTTOM },
  "╻": { [Style.BOLD]: Shapes.MIDDLE_TO_BOTTOM },

  // Double border
  "═": {
    [Style.NORMAL]: (xp, yp) => `M0,${0.5 - yp} L1,${0.5 - yp} M0,${0.5 + yp} L1,${0.5 + yp}`,
  },
  "║": { [Style.NORMAL]: (xp) => `M${0.5 - xp},0 L${0.5 - xp},1 M${0.5 + xp},0 L${0.5 + xp},1` },
  "╒": {
    [Style.NORMAL]: (xp, yp) =>
      `M.5,1 L.5,${0.5 - yp} L1,${0.5 - yp} M.5,${0.5 + yp} L1,${0.5 + yp}`,
  },
  "╓": {
    [Style.NORMAL]: (xp) => `M${0.5 - xp},1 L${0.5 - xp},.5 L1,.5 M${0.5 + xp},.5 L${0.5 + xp},1`,
  },
  "╔": {
    [Style.NORMAL]: (xp, yp) =>
      `M1,${0.5 - yp} L${0.5 - xp},${0.5 - yp} L${0.5 - xp},1 M1,${0.5 + yp} L${0.5 + xp},${0.5 + yp} L${0.5 + xp},1`,
  },
  "╕": {
    [Style.NORMAL]: (xp, yp) =>
      `M0,${0.5 - yp} L.5,${0.5 - yp} L.5,1 M0,${0.5 + yp} L.5,${0.5 + yp}`,
  },
  "╖": {
    [Style.NORMAL]: (xp) => `M${0.5 + xp},1 L${0.5 + xp},.5 L0,.5 M${0.5 - xp},.5 L${0.5 - xp},1`,
  },
  "╗": {
    [Style.NORMAL]: (xp, yp) =>
      `M0,${0.5 + yp} L${0.5 - xp},${0.5 + yp} L${0.5 - xp},1 M0,${0.5 - yp} L${0.5 + xp},${0.5 - yp} L${0.5 + xp},1`,
  },
  "╘": {
    [Style.NORMAL]: (xp, yp) =>
      `M.5,0 L.5,${0.5 + yp} L1,${0.5 + yp} M.5,${0.5 - yp} L1,${0.5 - yp}`,
  },
  "╙": {
    [Style.NORMAL]: (xp) => `M1,.5 L${0.5 - xp},.5 L${0.5 - xp},0 M${0.5 + xp},.5 L${0.5 + xp},0`,
  },
  "╚": {
    [Style.NORMAL]: (xp, yp) =>
      `M1,${0.5 - yp} L${0.5 + xp},${0.5 - yp} L${0.5 + xp},0 M1,${0.5 + yp} L${0.5 - xp},${0.5 + yp} L${0.5 - xp},0`,
  },
  "╛": {
    [Style.NORMAL]: (xp, yp) =>
      `M0,${0.5 + yp} L.5,${0.5 + yp} L.5,0 M0,${0.5 - yp} L.5,${0.5 - yp}`,
  },
  "╜": {
    [Style.NORMAL]: (xp) => `M0,.5 L${0.5 + xp},.5 L${0.5 + xp},0 M${0.5 - xp},.5 L${0.5 - xp},0`,
  },
  "╝": {
    [Style.NORMAL]: (xp, yp) =>
      `M0,${0.5 - yp} L${0.5 - xp},${0.5 - yp} L${0.5 - xp},0 M0,${0.5 + yp} L${0.5 + xp},${0.5 + yp} L${0.5 + xp},0`,
  },
  "╞": {
    [Style.NORMAL]: (xp, yp) =>
      `${Shapes.TOP_TO_BOTTOM} M.5,${0.5 - yp} L1,${0.5 - yp} M.5,${0.5 + yp} L1,${0.5 + yp}`,
  },
  "╟": {
    [Style.NORMAL]: (xp) =>
      `M${0.5 - xp},0 L${0.5 - xp},1 M${0.5 + xp},0 L${0.5 + xp},1 M${0.5 + xp},.5 L1,.5`,
  },
  "╠": {
    [Style.NORMAL]: (xp, yp) =>
      `M${0.5 - xp},0 L${0.5 - xp},1 M1,${0.5 + yp} L${0.5 + xp},${0.5 + yp} L${0.5 + xp},1 M1,${0.5 - yp} L${0.5 + xp},${0.5 - yp} L${0.5 + xp},0`,
  },
  "╡": {
    [Style.NORMAL]: (xp, yp) =>
      `${Shapes.TOP_TO_BOTTOM} M0,${0.5 - yp} L.5,${0.5 - yp} M0,${0.5 + yp} L.5,${0.5 + yp}`,
  },
  "╢": {
    [Style.NORMAL]: (xp) =>
      `M0,.5 L${0.5 - xp},.5 M${0.5 - xp},0 L${0.5 - xp},1 M${0.5 + xp},0 L${0.5 + xp},1`,
  },
  "╣": {
    [Style.NORMAL]: (xp, yp) =>
      `M${0.5 + xp},0 L${0.5 + xp},1 M0,${0.5 + yp} L${0.5 - xp},${0.5 + yp} L${0.5 - xp},1 M0,${0.5 - yp} L${0.5 - xp},${0.5 - yp} L${0.5 - xp},0`,
  },
  "╤": {
    [Style.NORMAL]: (xp, yp) =>
      `M0,${0.5 - yp} L1,${0.5 - yp} M0,${0.5 + yp} L1,${0.5 + yp} M.5,${0.5 + yp} L.5,1`,
  },
  "╥": {
    [Style.NORMAL]: (xp) =>
      `${Shapes.LEFT_TO_RIGHT} M${0.5 - xp},.5 L${0.5 - xp},1 M${0.5 + xp},.5 L${0.5 + xp},1`,
  },
  "╦": {
    [Style.NORMAL]: (xp, yp) =>
      `M0,${0.5 - yp} L1,${0.5 - yp} M0,${0.5 + yp} L${0.5 - xp},${0.5 + yp} L${0.5 - xp},1 M1,${0.5 + yp} L${0.5 + xp},${0.5 + yp} L${0.5 + xp},1`,
  },
  "╧": {
    [Style.NORMAL]: (xp, yp) =>
      `M.5,0 L.5,${0.5 - yp} M0,${0.5 - yp} L1,${0.5 - yp} M0,${0.5 + yp} L1,${0.5 + yp}`,
  },
  "╨": {
    [Style.NORMAL]: (xp) =>
      `${Shapes.LEFT_TO_RIGHT} M${0.5 - xp},.5 L${0.5 - xp},0 M${0.5 + xp},.5 L${0.5 + xp},0`,
  },
  "╩": {
    [Style.NORMAL]: (xp, yp) =>
      `M0,${0.5 + yp} L1,${0.5 + yp} M0,${0.5 - yp} L${0.5 - xp},${0.5 - yp} L${0.5 - xp},0 M1,${0.5 - yp} L${0.5 + xp},${0.5 - yp} L${0.5 + xp},0`,
  },
  "╪": {
    [Style.NORMAL]: (xp, yp) =>
      `${Shapes.TOP_TO_BOTTOM} M0,${0.5 - yp} L1,${0.5 - yp} M0,${0.5 + yp} L1,${0.5 + yp}`,
  },
  "╫": {
    [Style.NORMAL]: (xp) =>
      `${Shapes.LEFT_TO_RIGHT} M${0.5 - xp},0 L${0.5 - xp},1 M${0.5 + xp},0 L${0.5 + xp},1`,
  },
  "╬": {
    [Style.NORMAL]: (xp, yp) =>
      `M0,${0.5 + yp} L${0.5 - xp},${0.5 + yp} L${0.5 - xp},1 M1,${0.5 + yp} L${0.5 + xp},${0.5 + yp} L${0.5 + xp},1 M0,${0.5 - yp} L${0.5 - xp},${0.5 - yp} L${0.5 - xp},0 M1,${0.5 - yp} L${0.5 + xp},${0.5 - yp} L${0.5 + xp},0`,
  },

  // Diagonal
  "╱": { [Style.NORMAL]: "M1,0 L0,1" },
  "╲": { [Style.NORMAL]: "M0,0 L1,1" },
  "╳": { [Style.NORMAL]: "M1,0 L0,1 M0,0 L1,1" },

  // Mixed weight
  "╼": { [Style.NORMAL]: Shapes.MIDDLE_TO_LEFT, [Style.BOLD]: Shapes.MIDDLE_TO_RIGHT },
  "╽": { [Style.NORMAL]: Shapes.MIDDLE_TO_TOP, [Style.BOLD]: Shapes.MIDDLE_TO_BOTTOM },
  "╾": { [Style.NORMAL]: Shapes.MIDDLE_TO_RIGHT, [Style.BOLD]: Shapes.MIDDLE_TO_LEFT },
  "╿": { [Style.NORMAL]: Shapes.MIDDLE_TO_BOTTOM, [Style.BOLD]: Shapes.MIDDLE_TO_TOP },
  "┍": { [Style.NORMAL]: Shapes.MIDDLE_TO_BOTTOM, [Style.BOLD]: Shapes.MIDDLE_TO_RIGHT },
  "┎": { [Style.NORMAL]: Shapes.MIDDLE_TO_RIGHT, [Style.BOLD]: Shapes.MIDDLE_TO_BOTTOM },
  "┑": { [Style.NORMAL]: Shapes.MIDDLE_TO_BOTTOM, [Style.BOLD]: Shapes.MIDDLE_TO_LEFT },
  "┒": { [Style.NORMAL]: Shapes.MIDDLE_TO_LEFT, [Style.BOLD]: Shapes.MIDDLE_TO_BOTTOM },
  "┕": { [Style.NORMAL]: Shapes.MIDDLE_TO_TOP, [Style.BOLD]: Shapes.MIDDLE_TO_RIGHT },
  "┖": { [Style.NORMAL]: Shapes.MIDDLE_TO_RIGHT, [Style.BOLD]: Shapes.MIDDLE_TO_TOP },
  "┙": { [Style.NORMAL]: Shapes.MIDDLE_TO_TOP, [Style.BOLD]: Shapes.MIDDLE_TO_LEFT },
  "┚": { [Style.NORMAL]: Shapes.MIDDLE_TO_LEFT, [Style.BOLD]: Shapes.MIDDLE_TO_TOP },
  "┝": { [Style.NORMAL]: Shapes.TOP_TO_BOTTOM, [Style.BOLD]: Shapes.MIDDLE_TO_RIGHT },
  "┞": { [Style.NORMAL]: Shapes.RIGHT_TO_BOTTOM, [Style.BOLD]: Shapes.MIDDLE_TO_TOP },
  "┟": { [Style.NORMAL]: Shapes.TOP_TO_RIGHT, [Style.BOLD]: Shapes.MIDDLE_TO_BOTTOM },
  "┠": { [Style.NORMAL]: Shapes.MIDDLE_TO_RIGHT, [Style.BOLD]: Shapes.TOP_TO_BOTTOM },
  "┡": { [Style.NORMAL]: Shapes.MIDDLE_TO_BOTTOM, [Style.BOLD]: Shapes.TOP_TO_RIGHT },
  "┢": { [Style.NORMAL]: Shapes.MIDDLE_TO_TOP, [Style.BOLD]: Shapes.RIGHT_TO_BOTTOM },
  "┥": { [Style.NORMAL]: Shapes.TOP_TO_BOTTOM, [Style.BOLD]: Shapes.MIDDLE_TO_LEFT },
  "┦": { [Style.NORMAL]: Shapes.LEFT_TO_BOTTOM, [Style.BOLD]: Shapes.MIDDLE_TO_TOP },
  "┧": { [Style.NORMAL]: Shapes.TOP_TO_LEFT, [Style.BOLD]: Shapes.MIDDLE_TO_BOTTOM },
  "┨": { [Style.NORMAL]: Shapes.MIDDLE_TO_LEFT, [Style.BOLD]: Shapes.TOP_TO_BOTTOM },
  "┩": { [Style.NORMAL]: Shapes.MIDDLE_TO_BOTTOM, [Style.BOLD]: Shapes.TOP_TO_LEFT },
  "┪": { [Style.NORMAL]: Shapes.MIDDLE_TO_TOP, [Style.BOLD]: Shapes.LEFT_TO_BOTTOM },
  "┭": { [Style.NORMAL]: Shapes.RIGHT_TO_BOTTOM, [Style.BOLD]: Shapes.MIDDLE_TO_LEFT },
  "┮": { [Style.NORMAL]: Shapes.LEFT_TO_BOTTOM, [Style.BOLD]: Shapes.MIDDLE_TO_RIGHT },
  "┯": { [Style.NORMAL]: Shapes.MIDDLE_TO_BOTTOM, [Style.BOLD]: Shapes.LEFT_TO_RIGHT },
  "┰": { [Style.NORMAL]: Shapes.LEFT_TO_RIGHT, [Style.BOLD]: Shapes.MIDDLE_TO_BOTTOM },
  "┱": { [Style.NORMAL]: Shapes.MIDDLE_TO_RIGHT, [Style.BOLD]: Shapes.LEFT_TO_BOTTOM },
  "┲": { [Style.NORMAL]: Shapes.MIDDLE_TO_LEFT, [Style.BOLD]: Shapes.RIGHT_TO_BOTTOM },
  "┵": { [Style.NORMAL]: Shapes.TOP_TO_RIGHT, [Style.BOLD]: Shapes.MIDDLE_TO_LEFT },
  "┶": { [Style.NORMAL]: Shapes.TOP_TO_LEFT, [Style.BOLD]: Shapes.MIDDLE_TO_RIGHT },
  "┷": { [Style.NORMAL]: Shapes.MIDDLE_TO_TOP, [Style.BOLD]: Shapes.LEFT_TO_RIGHT },
  "┸": { [Style.NORMAL]: Shapes.LEFT_TO_RIGHT, [Style.BOLD]: Shapes.MIDDLE_TO_TOP },
  "┹": { [Style.NORMAL]: Shapes.MIDDLE_TO_RIGHT, [Style.BOLD]: Shapes.TOP_TO_LEFT },
  "┺": { [Style.NORMAL]: Shapes.MIDDLE_TO_LEFT, [Style.BOLD]: Shapes.TOP_TO_RIGHT },
  "┽": {
    [Style.NORMAL]: `${Shapes.TOP_TO_BOTTOM} ${Shapes.MIDDLE_TO_RIGHT}`,
    [Style.BOLD]: Shapes.MIDDLE_TO_LEFT,
  },
  "┾": {
    [Style.NORMAL]: `${Shapes.TOP_TO_BOTTOM} ${Shapes.MIDDLE_TO_LEFT}`,
    [Style.BOLD]: Shapes.MIDDLE_TO_RIGHT,
  },
  "┿": { [Style.NORMAL]: Shapes.TOP_TO_BOTTOM, [Style.BOLD]: Shapes.LEFT_TO_RIGHT },
  "╀": {
    [Style.NORMAL]: `${Shapes.LEFT_TO_RIGHT} ${Shapes.MIDDLE_TO_BOTTOM}`,
    [Style.BOLD]: Shapes.MIDDLE_TO_TOP,
  },
  "╁": {
    [Style.NORMAL]: `${Shapes.MIDDLE_TO_TOP} ${Shapes.LEFT_TO_RIGHT}`,
    [Style.BOLD]: Shapes.MIDDLE_TO_BOTTOM,
  },
  "╂": { [Style.NORMAL]: Shapes.LEFT_TO_RIGHT, [Style.BOLD]: Shapes.TOP_TO_BOTTOM },
  "╃": { [Style.NORMAL]: Shapes.RIGHT_TO_BOTTOM, [Style.BOLD]: Shapes.TOP_TO_LEFT },
  "╄": { [Style.NORMAL]: Shapes.LEFT_TO_BOTTOM, [Style.BOLD]: Shapes.TOP_TO_RIGHT },
  "╅": { [Style.NORMAL]: Shapes.TOP_TO_RIGHT, [Style.BOLD]: Shapes.LEFT_TO_BOTTOM },
  "╆": { [Style.NORMAL]: Shapes.TOP_TO_LEFT, [Style.BOLD]: Shapes.RIGHT_TO_BOTTOM },
  "╇": {
    [Style.NORMAL]: Shapes.MIDDLE_TO_BOTTOM,
    [Style.BOLD]: `${Shapes.MIDDLE_TO_TOP} ${Shapes.LEFT_TO_RIGHT}`,
  },
  "╈": {
    [Style.NORMAL]: Shapes.MIDDLE_TO_TOP,
    [Style.BOLD]: `${Shapes.LEFT_TO_RIGHT} ${Shapes.MIDDLE_TO_BOTTOM}`,
  },
  "╉": {
    [Style.NORMAL]: Shapes.MIDDLE_TO_RIGHT,
    [Style.BOLD]: `${Shapes.TOP_TO_BOTTOM} ${Shapes.MIDDLE_TO_LEFT}`,
  },
  "╊": {
    [Style.NORMAL]: Shapes.MIDDLE_TO_LEFT,
    [Style.BOLD]: `${Shapes.TOP_TO_BOTTOM} ${Shapes.MIDDLE_TO_RIGHT}`,
  },

  // Dashed
  "╌": { [Style.NORMAL]: Shapes.TWO_DASHES_HORIZONTAL },
  "╍": { [Style.BOLD]: Shapes.TWO_DASHES_HORIZONTAL },
  "┄": { [Style.NORMAL]: Shapes.THREE_DASHES_HORIZONTAL },
  "┅": { [Style.BOLD]: Shapes.THREE_DASHES_HORIZONTAL },
  "┈": { [Style.NORMAL]: Shapes.FOUR_DASHES_HORIZONTAL },
  "┉": { [Style.BOLD]: Shapes.FOUR_DASHES_HORIZONTAL },
  "╎": { [Style.NORMAL]: Shapes.TWO_DASHES_VERTICAL },
  "╏": { [Style.BOLD]: Shapes.TWO_DASHES_VERTICAL },
  "┆": { [Style.NORMAL]: Shapes.THREE_DASHES_VERTICAL },
  "┇": { [Style.BOLD]: Shapes.THREE_DASHES_VERTICAL },
  "┊": { [Style.NORMAL]: Shapes.FOUR_DASHES_VERTICAL },
  "┋": { [Style.BOLD]: Shapes.FOUR_DASHES_VERTICAL },

  // Curved
  "╭": {
    [Style.NORMAL]: (xp, yp) =>
      `M.5,1 L.5,${0.5 + (yp / 0.15) * 0.5} C.5,${0.5 + (yp / 0.15) * 0.5},.5,.5,1,.5`,
  },
  "╮": {
    [Style.NORMAL]: (xp, yp) =>
      `M.5,1 L.5,${0.5 + (yp / 0.15) * 0.5} C.5,${0.5 + (yp / 0.15) * 0.5},.5,.5,0,.5`,
  },
  "╯": {
    [Style.NORMAL]: (xp, yp) =>
      `M.5,0 L.5,${0.5 - (yp / 0.15) * 0.5} C.5,${0.5 - (yp / 0.15) * 0.5},.5,.5,0,.5`,
  },
  "╰": {
    [Style.NORMAL]: (xp, yp) =>
      `M.5,0 L.5,${0.5 - (yp / 0.15) * 0.5} C.5,${0.5 - (yp / 0.15) * 0.5},.5,.5,1,.5`,
  },
};

interface IVectorShape {
  d: string;
  type: VectorType;
  leftPadding?: number;
  rightPadding?: number;
}

enum VectorType {
  FILL = 0,
  STROKE = 1,
}

/**
 * This contains the definitions of the primarily used box drawing characters as vector shapes. The
 * reason these characters are defined specially is to avoid common problems if a user's font has
 * not been patched with powerline characters and also to get pixel perfect rendering as rendering
 * issues can occur around AA/SPAA.
 *
 * The line variants draw beyond the cell and get clipped to ensure the end of the line is not
 * visible.
 *
 * Original symbols defined in https://github.com/powerline/fontpatcher
 */
const powerlineDefinitions: Record<string, IVectorShape | undefined> = {
  // Git branch
  "\u{E0A0}": {
    d: "M.3,1 L.03,1 L.03,.88 C.03,.82,.06,.78,.11,.73 C.15,.7,.2,.68,.28,.65 L.43,.6 C.49,.58,.53,.56,.56,.53 C.59,.5,.6,.47,.6,.43 L.6,.27 L.4,.27 L.69,.1 L.98,.27 L.78,.27 L.78,.46 C.78,.52,.76,.56,.72,.61 C.68,.66,.63,.67,.56,.7 L.48,.72 C.42,.74,.38,.76,.35,.78 C.32,.8,.31,.84,.31,.88 L.31,1 M.3,.5 L.03,.59 L.03,.09 L.3,.09 L.3,.655",
    type: VectorType.FILL,
  },
  // L N
  "\u{E0A1}": {
    d: "M.7,.4 L.7,.47 L.2,.47 L.2,.03 L.355,.03 L.355,.4 L.705,.4 M.7,.5 L.86,.5 L.86,.95 L.69,.95 L.44,.66 L.46,.86 L.46,.95 L.3,.95 L.3,.49 L.46,.49 L.71,.78 L.69,.565 L.69,.5",
    type: VectorType.FILL,
  },
  // Lock
  "\u{E0A2}": {
    d: "M.25,.94 C.16,.94,.11,.92,.11,.87 L.11,.53 C.11,.48,.15,.455,.23,.45 L.23,.3 C.23,.25,.26,.22,.31,.19 C.36,.16,.43,.15,.51,.15 C.59,.15,.66,.16,.71,.19 C.77,.22,.79,.26,.79,.3 L.79,.45 C.87,.45,.91,.48,.91,.53 L.91,.87 C.91,.92,.86,.94,.77,.94 L.24,.94 M.53,.2 C.49,.2,.45,.21,.42,.23 C.39,.25,.38,.27,.38,.3 L.38,.45 L.68,.45 L.68,.3 C.68,.27,.67,.25,.64,.23 C.61,.21,.58,.2,.53,.2 M.58,.82 L.58,.66 C.63,.65,.65,.63,.65,.6 C.65,.58,.64,.57,.61,.56 C.58,.55,.56,.54,.52,.54 C.48,.54,.46,.55,.43,.56 C.4,.57,.39,.59,.39,.6 C.39,.63,.41,.64,.46,.66 L.46,.82 L.57,.82",
    type: VectorType.FILL,
  },
  // Right triangle solid
  "\u{E0B0}": { d: "M0,0 L1,.5 L0,1", type: VectorType.FILL, rightPadding: 2 },
  // Right triangle line
  "\u{E0B1}": {
    d: "M-1,-.5 L1,.5 L-1,1.5",
    type: VectorType.STROKE,
    leftPadding: 1,
    rightPadding: 1,
  },
  // Left triangle solid
  "\u{E0B2}": { d: "M1,0 L0,.5 L1,1", type: VectorType.FILL, leftPadding: 2 },
  // Left triangle line
  "\u{E0B3}": {
    d: "M2,-.5 L0,.5 L2,1.5",
    type: VectorType.STROKE,
    leftPadding: 1,
    rightPadding: 1,
  },
  // Right semi-circle solid
  "\u{E0B4}": {
    d: "M0,0 L0,1 C0.552,1,1,0.776,1,.5 C1,0.224,0.552,0,0,0",
    type: VectorType.FILL,
    rightPadding: 1,
  },
  // Right semi-circle line
  "\u{E0B5}": {
    d: "M.2,1 C.422,1,.8,.826,.78,.5 C.8,.174,0.422,0,.2,0",
    type: VectorType.STROKE,
    rightPadding: 1,
  },
  // Left semi-circle solid
  "\u{E0B6}": {
    d: "M1,0 L1,1 C0.448,1,0,0.776,0,.5 C0,0.224,0.448,0,1,0",
    type: VectorType.FILL,
    leftPadding: 1,
  },
  // Left semi-circle line
  "\u{E0B7}": {
    d: "M.8,1 C0.578,1,0.2,.826,.22,.5 C0.2,0.174,0.578,0,0.8,0",
    type: VectorType.STROKE,
    leftPadding: 1,
  },
  // Lower left triangle
  "\u{E0B8}": { d: "M-.5,-.5 L1.5,1.5 L-.5,1.5", type: VectorType.FILL },
  // Backslash separator
  "\u{E0B9}": { d: "M-.5,-.5 L1.5,1.5", type: VectorType.STROKE, leftPadding: 1, rightPadding: 1 },
  // Lower right triangle
  "\u{E0BA}": { d: "M1.5,-.5 L-.5,1.5 L1.5,1.5", type: VectorType.FILL },
  // Upper left triangle
  "\u{E0BC}": { d: "M1.5,-.5 L-.5,1.5 L-.5,-.5", type: VectorType.FILL },
  // Forward slash separator
  "\u{E0BD}": { d: "M1.5,-.5 L-.5,1.5", type: VectorType.STROKE, leftPadding: 1, rightPadding: 1 },
  // Upper right triangle
  "\u{E0BE}": { d: "M-.5,-.5 L1.5,1.5 L1.5,-.5", type: VectorType.FILL },
};
// Forward slash separator redundant
powerlineDefinitions["\u{E0BB}"] = powerlineDefinitions["\u{E0BD}"];
// Backslash separator redundant
powerlineDefinitions["\u{E0BF}"] = powerlineDefinitions["\u{E0B9}"];

/** Draw `char` into a cell at `x`, `y` in the context's fill color; false if it has no shape here. */
export function drawCustomGlyph(
  ctx: Context,
  char: string,
  x: number,
  y: number,
  cellWidth: number,
  cellHeight: number,
  fontSize: number,
  devicePixelRatio: number,
): boolean {
  const blocks = blockElementDefinitions[char];
  if (blocks) {
    for (const block of blocks) drawBlock(ctx, block, x, y, cellWidth, cellHeight);
    return true;
  }
  const pattern = patternCharacterDefinitions[char];
  if (pattern) {
    drawPattern(ctx, pattern, x, y, cellWidth, cellHeight);
    return true;
  }
  const box = boxDrawingDefinitions[char];
  if (box) {
    drawBox(ctx, box, x, y, cellWidth, cellHeight, devicePixelRatio);
    return true;
  }
  const shape = powerlineDefinitions[char];
  if (shape) {
    drawPowerline(ctx, shape, x, y, cellWidth, cellHeight, fontSize, devicePixelRatio);
    return true;
  }
  return false;
}

/** Eighths of a cell, with edges on whole pixels so that neighbours meet without a seam. */
function drawBlock(
  ctx: Context,
  block: IBlockVector,
  x: number,
  y: number,
  cellWidth: number,
  cellHeight: number,
): void {
  const left = Math.round((block.x * cellWidth) / 8);
  const top = Math.round((block.y * cellHeight) / 8);
  const right = Math.round(((block.x + block.w) * cellWidth) / 8);
  const bottom = Math.round(((block.y + block.h) * cellHeight) / 8);
  ctx.fillRect(x + left, y + top, Math.max(1, right - left), Math.max(1, bottom - top));
}

/** A shade: the pattern's pixels, repeated from the canvas's origin as a canvas pattern is. */
function drawPattern(
  ctx: Context,
  pattern: readonly (readonly number[])[],
  x: number,
  y: number,
  cellWidth: number,
  cellHeight: number,
): void {
  for (let row = y; row < y + cellHeight; row++) {
    const line = pattern[row % pattern.length]!;
    for (let column = x; column < x + cellWidth; column++) {
      if (line[column % line.length]) ctx.fillRect(column, row, 1, 1);
    }
  }
}

function drawBox(
  ctx: Context,
  definition: Record<number, string | ((xp: number, yp: number) => string)>,
  x: number,
  y: number,
  cellWidth: number,
  cellHeight: number,
  devicePixelRatio: number,
): void {
  ctx.strokeStyle = ctx.fillStyle;
  for (const [weight, instructions] of Object.entries(definition)) {
    ctx.beginPath();
    ctx.lineWidth = devicePixelRatio * Number(weight);
    const path =
      typeof instructions === "function"
        ? instructions(0.15, (0.15 / cellHeight) * cellWidth)
        : instructions;
    trace(ctx, path, (args) => {
      // On half pixels, so that lines are crisp at 100%.
      const place = (value: number, size: number) =>
        value === 0 ? 0 : Math.max(0, Math.min(Math.round(value * size + 0.5) - 0.5, size));
      return args.map((value, index) =>
        index % 2 === 0 ? x + place(value, cellWidth) : y + place(value, cellHeight),
      );
    });
    ctx.stroke();
    ctx.closePath();
  }
}

function drawPowerline(
  ctx: Context,
  { d, type, leftPadding = 0, rightPadding = 0 }: IVectorShape,
  x: number,
  y: number,
  cellWidth: number,
  cellHeight: number,
  fontSize: number,
  devicePixelRatio: number,
): void {
  const clip = new Path2D();
  clip.rect(x, y, cellWidth, cellHeight);
  ctx.clip(clip);
  ctx.beginPath();
  const lineWidth = (fontSize / 12) * devicePixelRatio;
  ctx.lineWidth = lineWidth;
  const left = (leftPadding * lineWidth) / 2;
  const right = (rightPadding * lineWidth) / 2;
  trace(ctx, d, (args) =>
    args.map((value, index) =>
      index % 2 === 0 ? x + left + value * (cellWidth - left - right) : y + value * cellHeight,
    ),
  );
  if (type === VectorType.STROKE) {
    ctx.strokeStyle = ctx.fillStyle;
    ctx.stroke();
  } else ctx.fill();
  ctx.closePath();
}

/** Run an SVG path of M, L and C instructions, with `place` putting its points on the canvas. */
function trace(ctx: Context, path: string, place: (args: number[]) => number[]): void {
  for (const instruction of path.split(" ")) {
    const parts = instruction.slice(1).split(",");
    if (!parts[0] || !parts[1]) continue;
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = place(parts.map(Number));
    if (instruction.startsWith("M")) ctx.moveTo(a, b);
    else if (instruction.startsWith("L")) ctx.lineTo(a, b);
    else ctx.bezierCurveTo(a, b, c, d, e, f);
  }
}
