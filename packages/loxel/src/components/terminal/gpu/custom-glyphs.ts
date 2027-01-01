/**
 * Whole-pixel custom glyph rasterizer for Box Drawing (U+2500..U+257F), Block Elements
 * (U+2580..U+259F), and Powerline symbols (U+E0B0..U+E0B3).
 *
 * Replaces `XTERM_WEBGL_PIXEL_GRID_PATCHES` as a first-class feature of the GPU renderer: every
 * rectangle edge snaps to whole device pixels (`Math.round(x * cellW / 8)`), eliminating
 * anti-aliased seams inside quadrant/eighth block art (like the Claude Code mascot) and box tables
 * at 1x, 1.5x, and 2x DPR.
 */

export function isCustomGlyphCodePoint(cp: number): boolean {
  return (
    (cp >= 0x2500 && cp <= 0x259f) ||
    cp === 0xe0b0 ||
    cp === 0xe0b1 ||
    cp === 0xe0b2 ||
    cp === 0xe0b3
  );
}

interface EighthRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Block element definitions in 8x8 cell units (U+2580..U+259F). */
const BLOCK_ELEMENT_RECTS: Readonly<Record<number, readonly EighthRect[]>> = {
  0x2580: [{ x: 0, y: 0, w: 8, h: 4 }], // ▀
  0x2581: [{ x: 0, y: 7, w: 8, h: 1 }], // ▁
  0x2582: [{ x: 0, y: 6, w: 8, h: 2 }], // ▂
  0x2583: [{ x: 0, y: 5, w: 8, h: 3 }], // ▃
  0x2584: [{ x: 0, y: 4, w: 8, h: 4 }], // ▄
  0x2585: [{ x: 0, y: 3, w: 8, h: 5 }], // ▅
  0x2586: [{ x: 0, y: 2, w: 8, h: 6 }], // ▆
  0x2587: [{ x: 0, y: 1, w: 8, h: 7 }], // ▇
  0x2588: [{ x: 0, y: 0, w: 8, h: 8 }], // █
  0x2589: [{ x: 0, y: 0, w: 7, h: 8 }], // ▉
  0x258a: [{ x: 0, y: 0, w: 6, h: 8 }], // ▊
  0x258b: [{ x: 0, y: 0, w: 5, h: 8 }], // ▋
  0x258c: [{ x: 0, y: 0, w: 4, h: 8 }], // ▌
  0x258d: [{ x: 0, y: 0, w: 3, h: 8 }], // ▍
  0x258e: [{ x: 0, y: 0, w: 2, h: 8 }], // ▎
  0x258f: [{ x: 0, y: 0, w: 1, h: 8 }], // ▏
  0x2590: [{ x: 4, y: 0, w: 4, h: 8 }], // ▐
  0x2594: [{ x: 0, y: 0, w: 8, h: 1 }], // ▔
  0x2595: [{ x: 7, y: 0, w: 1, h: 8 }], // ▕
  0x2596: [{ x: 0, y: 4, w: 4, h: 4 }], // ▖
  0x2597: [{ x: 4, y: 4, w: 4, h: 4 }], // ▗
  0x2598: [{ x: 0, y: 0, w: 4, h: 4 }], // ▘
  0x2599: [
    { x: 0, y: 0, w: 4, h: 8 },
    { x: 4, y: 4, w: 4, h: 4 },
  ], // ▙
  0x259a: [
    { x: 0, y: 0, w: 4, h: 4 },
    { x: 4, y: 4, w: 4, h: 4 },
  ], // ▚
  0x259b: [
    { x: 0, y: 0, w: 8, h: 4 },
    { x: 0, y: 4, w: 4, h: 4 },
  ], // ▛
  0x259c: [
    { x: 0, y: 0, w: 8, h: 4 },
    { x: 4, y: 4, w: 4, h: 4 },
  ], // ▜
  0x259d: [{ x: 4, y: 0, w: 4, h: 4 }], // ▝
  0x259e: [
    { x: 4, y: 0, w: 4, h: 4 },
    { x: 0, y: 4, w: 4, h: 4 },
  ], // ▞
  0x259f: [
    { x: 4, y: 0, w: 4, h: 4 },
    { x: 0, y: 4, w: 8, h: 4 },
  ], // ▟
};

type StrokeStyle = 0 | 1 | 2 | 3; // 0=none, 1=light, 2=heavy, 3=double

/** [up, right, down, left] stroke table for common box-drawing characters. */
const BOX_ARMS: Readonly<
  Record<number, readonly [StrokeStyle, StrokeStyle, StrokeStyle, StrokeStyle]>
> = {
  0x2500: [0, 1, 0, 1], // ─
  0x2501: [0, 2, 0, 2], // ━
  0x2502: [1, 0, 1, 0], // │
  0x2503: [2, 0, 2, 0], // ┃
  0x250c: [0, 1, 1, 0], // ┌
  0x250d: [0, 2, 1, 0], // ┍
  0x250e: [0, 1, 2, 0], // ┎
  0x250f: [0, 2, 2, 0], // ┏
  0x2510: [0, 0, 1, 1], // ┐
  0x2511: [0, 0, 1, 2], // ┑
  0x2512: [0, 0, 2, 1], // ┒
  0x2513: [0, 0, 2, 2], // ┓
  0x2514: [1, 1, 0, 0], // └
  0x2515: [1, 2, 0, 0], // ┕
  0x2516: [2, 1, 0, 0], // ┖
  0x2517: [2, 2, 0, 0], // ┗
  0x2518: [1, 0, 0, 1], // ┘
  0x2519: [1, 0, 0, 2], // ┙
  0x251a: [2, 0, 0, 1], // ┚
  0x251b: [2, 0, 0, 2], // ┛
  0x251c: [1, 1, 1, 0], // ├
  0x2520: [2, 1, 2, 0], // ┠
  0x2523: [2, 2, 2, 0], // ┣
  0x2524: [1, 0, 1, 1], // ┤
  0x2528: [2, 0, 2, 1], // ┨
  0x252b: [2, 0, 2, 2], // ┫
  0x252c: [0, 1, 1, 1], // ┬
  0x2533: [0, 2, 2, 2], // ┳
  0x2534: [1, 1, 0, 1], // ┴
  0x253b: [2, 2, 0, 2], // ┻
  0x253c: [1, 1, 1, 1], // ┼
  0x2542: [2, 1, 2, 1], // ╂
  0x254b: [2, 2, 2, 2], // ╋
  0x2550: [0, 3, 0, 3], // ═
  0x2551: [3, 0, 3, 0], // ║
  0x2554: [0, 3, 3, 0], // ╔
  0x2557: [0, 0, 3, 3], // ╗
  0x255a: [3, 3, 0, 0], // ╚
  0x255d: [3, 0, 0, 3], // ╝
  0x2560: [3, 3, 3, 0], // ╠
  0x2563: [3, 0, 3, 3], // ╣
  0x2566: [0, 3, 3, 3], // ╦
  0x2569: [3, 3, 0, 3], // ╩
  0x256c: [3, 3, 3, 3], // ╬
  0x2574: [0, 0, 0, 1], // ╴
  0x2575: [1, 0, 0, 0], // ╵
  0x2576: [0, 1, 0, 0], // ╶
  0x2577: [0, 0, 1, 0], // ╷
  0x2578: [0, 0, 0, 2], // ╸
  0x2579: [2, 0, 0, 0], // ╹
  0x257a: [0, 2, 0, 0], // ╺
  0x257b: [0, 0, 2, 0], // ╻
};

/**
 * Draw a custom glyph into `ctx` inside `[ox, oy, cellW, cellH]` in white (`#ffffff`, with alpha
 * for shades). Returns `true` if drawn; `false` to fall back to font rasterization.
 */
export function drawCustomGlyph(
  ctx: OffscreenCanvasRenderingContext2D,
  cp: number,
  ox: number,
  oy: number,
  cellW: number,
  cellH: number,
  dpr: number,
): boolean {
  // 1. Block elements (whole-pixel snapped eighths)
  const rects = BLOCK_ELEMENT_RECTS[cp];
  if (rects) {
    ctx.fillStyle = "#ffffff";
    for (const r of rects) {
      const x0 = Math.round((r.x * cellW) / 8);
      const y0 = Math.round((r.y * cellH) / 8);
      const w = Math.max(1, Math.round(((r.x + r.w) * cellW) / 8) - x0);
      const h = Math.max(1, Math.round(((r.y + r.h) * cellH) / 8) - y0);
      ctx.fillRect(ox + x0, oy + y0, w, h);
    }
    return true;
  }

  // 2. Shade blocks: ░ ▒ ▓
  if (cp === 0x2591 || cp === 0x2592 || cp === 0x2593) {
    const alpha = cp === 0x2591 ? 0.25 : cp === 0x2592 ? 0.5 : 0.75;
    ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
    ctx.fillRect(ox, oy, cellW, cellH);
    return true;
  }

  // 3. Rounded corners: ╭ ╮ ╯ ╰
  if (cp >= 0x256d && cp <= 0x2570) {
    const light = Math.max(1, Math.round(dpr));
    const cx = Math.floor((cellW - light) / 2) + light / 2;
    const cy = Math.floor((cellH - light) / 2) + light / 2;
    const rad = Math.min(cx, cy, cellW - cx, cellH - cy);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = light;
    ctx.beginPath();
    if (cp === 0x256d) {
      // ╭
      ctx.moveTo(ox + cellW, oy + cy);
      ctx.arcTo(ox + cx, oy + cy, ox + cx, oy + cellH, rad);
      ctx.lineTo(ox + cx, oy + cellH);
    } else if (cp === 0x256e) {
      // ╮
      ctx.moveTo(ox, oy + cy);
      ctx.arcTo(ox + cx, oy + cy, ox + cx, oy + cellH, rad);
      ctx.lineTo(ox + cx, oy + cellH);
    } else if (cp === 0x256f) {
      // ╯
      ctx.moveTo(ox, oy + cy);
      ctx.arcTo(ox + cx, oy + cy, ox + cx, oy, rad);
      ctx.lineTo(ox + cx, oy);
    } else {
      // ╰
      ctx.moveTo(ox + cellW, oy + cy);
      ctx.arcTo(ox + cx, oy + cy, ox + cx, oy, rad);
      ctx.lineTo(ox + cx, oy);
    }
    ctx.stroke();
    return true;
  }

  // 4. Orthogonal box-drawing lines (light, heavy, double) snapped to whole pixels
  const arms = BOX_ARMS[cp];
  if (arms) {
    const [up, right, down, left] = arms;
    const light = Math.max(1, Math.round(dpr));
    const heavy = light * 2;
    const cx = Math.floor((cellW - light) / 2);
    const cy = Math.floor((cellH - light) / 2);
    const gap = Math.max(1, light);
    ctx.fillStyle = "#ffffff";

    const drawVert = (style: StrokeStyle, yStart: number, yEnd: number) => {
      const h = Math.max(0, yEnd - yStart);
      if (style === 1) ctx.fillRect(ox + cx, oy + yStart, light, h);
      else if (style === 2)
        ctx.fillRect(ox + Math.floor((cellW - heavy) / 2), oy + yStart, heavy, h);
      else if (style === 3) {
        ctx.fillRect(ox + cx - gap, oy + yStart, light, h);
        ctx.fillRect(ox + cx + gap, oy + yStart, light, h);
      }
    };
    const drawHoriz = (style: StrokeStyle, xStart: number, xEnd: number) => {
      const w = Math.max(0, xEnd - xStart);
      if (style === 1) ctx.fillRect(ox + xStart, oy + cy, w, light);
      else if (style === 2)
        ctx.fillRect(ox + xStart, oy + Math.floor((cellH - heavy) / 2), w, heavy);
      else if (style === 3) {
        ctx.fillRect(ox + xStart, oy + cy - gap, w, light);
        ctx.fillRect(ox + xStart, oy + cy + gap, w, light);
      }
    };

    const midYBottom = Math.min(cellH, cy + (left === 2 || right === 2 ? heavy : light));
    const midXRight = Math.min(cellW, cx + (up === 2 || down === 2 ? heavy : light));
    if (up) drawVert(up, 0, midYBottom);
    if (down) drawVert(down, cy, cellH);
    if (left) drawHoriz(left, 0, midXRight);
    if (right) drawHoriz(right, cx, cellW);
    return true;
  }

  // 5. Powerline triangles:    
  if (cp === 0xe0b0 || cp === 0xe0b2) {
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    if (cp === 0xe0b0) {
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + cellW, oy + cellH / 2);
      ctx.lineTo(ox, oy + cellH);
    } else {
      ctx.moveTo(ox + cellW, oy);
      ctx.lineTo(ox, oy + cellH / 2);
      ctx.lineTo(ox + cellW, oy + cellH);
    }
    ctx.closePath();
    ctx.fill();
    return true;
  }
  if (cp === 0xe0b1 || cp === 0xe0b3) {
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = Math.max(1, Math.round(dpr));
    ctx.beginPath();
    if (cp === 0xe0b1) {
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + cellW - 1, oy + cellH / 2);
      ctx.lineTo(ox, oy + cellH);
    } else {
      ctx.moveTo(ox + cellW, oy);
      ctx.lineTo(ox + 1, oy + cellH / 2);
      ctx.lineTo(ox + cellW, oy + cellH);
    }
    ctx.stroke();
    return true;
  }

  return false;
}
