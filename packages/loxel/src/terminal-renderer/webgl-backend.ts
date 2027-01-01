/**
 * Draws terminals with WebGL2, where there is no WebGPU. A window may hold only a few WebGL
 * contexts, so all terminals share one: each frame, the ones that changed are drawn side by side on
 * one canvas, and copied from there to their panels' canvases. Handing over whole bitmaps instead
 * (`transferToImageBitmap`) costs over a millisecond for each panel.
 */
import {
  BYTES_PER_PIXEL,
  GLYPH_WORDS,
  type GlyphAtlas,
  type GlyphUpload,
  LAYER_SIZE,
  type LayerKind,
} from "./glyph-atlas";
import {
  colorChannels,
  type GpuBackend,
  type GpuSurface,
  type OnBackendLost,
  type Picture,
  RECT_WORDS,
} from "./gpu-backend";
import { PAINTED_WORDS, UNDERLINE_WORDS } from "./row-painter";

const COMMON = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
precision highp usampler2D;
uniform ivec4 grid;
vec2 corner() { return vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)); }
vec4 unpack(uint color) {
  return vec4(color & 255u, (color >> 8) & 255u, (color >> 16) & 255u, color >> 24) / 255.0;
}
vec4 place(vec2 pixel) {
  vec2 size = vec2(grid.xy * grid.zw);
  return vec4(pixel.x / size.x * 2.0 - 1.0, 1.0 - pixel.y / size.y * 2.0, 0.0, 1.0);
}
layout(location = 0) in uvec3 item;
`;

const BACKGROUND_VERTEX = /* glsl */ `${COMMON}
flat out vec4 color;
void main() {
  color = unpack(item.z);
  vec2 at = vec2(gl_InstanceID % grid.x, gl_InstanceID / grid.x);
  gl_Position = place((at + (item.z == 0u ? vec2(0.0) : corner())) * vec2(grid.zw));
}`;

const RECT_VERTEX = /* glsl */ `${COMMON}
flat out vec4 color;
void main() {
  color = unpack(item.z);
  vec2 from = vec2(item.x & 65535u, item.x >> 16);
  gl_Position = place(from + corner() * vec2(item.y & 65535u, item.y >> 16));
}`;

const FILL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
flat in vec4 color;
out vec4 result;
void main() { result = vec4(color.rgb * color.a, color.a); }`;

/** `isText`: items are cells in order; otherwise underlines, which say where they are. */
const glyphVertex = (isText: boolean) => /* glsl */ `${COMMON}
uniform usampler2D glyphs;
out vec2 texel;
flat out vec4 color;
flat out uint layer;
void main() {
  ${
    isText
      ? `uint index = item.x & 0x7fffffffu;
  bool clipLeft = item.x >> 31 == 1u;
  color = unpack(item.y);
  vec2 cell = vec2(gl_InstanceID % grid.x, gl_InstanceID / grid.x);`
      : `uint index = item.y;
  bool clipLeft = false;
  color = unpack(item.z);
  vec2 cell = vec2(item.x & 65535u, item.x >> 16);`
  }
  uvec4 glyph = texelFetch(glyphs, ivec2(int(index) & 1023, int(index) >> 10), 0);
  vec2 size = vec2(glyph.y & 65535u, glyph.y >> 16);
  vec2 offset = vec2(glyph.z & 65535u, glyph.z >> 16) - 32768.0;
  vec2 from = vec2(clipLeft && offset.x < 0.0 ? min(-offset.x, size.x) : 0.0, 0.0);
  vec2 inside = from + corner() * (size - from);
  gl_Position = place(cell * vec2(grid.zw) + offset + inside);
  texel = vec2(glyph.x & 65535u, glyph.x >> 16) + inside;
  layer = glyph.w;
}`;

const GLYPH_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray masks;
uniform sampler2DArray colored;
in vec2 texel;
flat in vec4 color;
flat in uint layer;
out vec4 result;
void main() {
  ivec3 at = ivec3(ivec2(floor(texel)), int(layer & 255u));
  if ((layer & 256u) != 0u) {
    result = texelFetch(colored, at, 0) * color.a;
    return;
  }
  float alpha = texelFetch(masks, at, 0).r * color.a;
  result = vec4(color.rgb * alpha, alpha);
}`;

const TABLE_WIDTH = 1024;
/** Texture units. */
const UNIT = { glyphs: 0, mask: 1, color: 2 } as const;
const KINDS = ["mask", "color"] as const satisfies LayerKind[];

interface Program {
  program: WebGLProgram;
  grid: WebGLUniformLocation | null;
}

/** A vertex buffer of three-word items, one to an instance. */
class ItemBuffer {
  private readonly array: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  private size = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.array = gl.createVertexArray();
    this.buffer = gl.createBuffer();
    gl.bindVertexArray(this.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 3, gl.UNSIGNED_INT, 12, 0);
    gl.vertexAttribDivisor(0, 1);
  }

  /** Write the words `from` up to `to`, or all if the buffer has to grow. */
  write(words: Uint32Array, from: number, to: number): void {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (words.byteLength > this.size) {
      this.size = words.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, words, gl.DYNAMIC_DRAW);
    } else if (to > from) gl.bufferSubData(gl.ARRAY_BUFFER, from * 4, words, from, to - from);
  }

  draw(count: number): void {
    const { gl } = this;
    gl.bindVertexArray(this.array);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  delete(): void {
    this.gl.deleteVertexArray(this.array);
    this.gl.deleteBuffer(this.buffer);
  }
}

const cssColor = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;

class WebGlSurface implements GpuSurface {
  readonly context: OffscreenCanvasRenderingContext2D;
  readonly cells: ItemBuffer;
  readonly underlines: ItemBuffer;
  readonly rects: ItemBuffer;

  constructor(
    gl: WebGL2RenderingContext,
    readonly canvas: OffscreenCanvas,
  ) {
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("The canvas has no 2D context");
    this.context = context;
    this.cells = new ItemBuffer(gl);
    this.underlines = new ItemBuffer(gl);
    this.rects = new ItemBuffer(gl);
  }

  dispose(background: number): void {
    const { context, canvas } = this;
    context.fillStyle = cssColor(background);
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (const items of [this.cells, this.underlines, this.rects]) items.delete();
  }
}

/** Where a frame's pictures are on the shared canvas. */
interface Placed {
  surface: WebGlSurface;
  picture: Picture;
  x: number;
  y: number;
  width: number;
  height: number;
}

export class WebGlBackend implements GpuBackend {
  readonly kind = "webgl2";
  private readonly canvas: OffscreenCanvas;
  private readonly gl: WebGL2RenderingContext;
  private readonly programs: Record<"background" | "underline" | "text" | "rect", Program>;
  private readonly maxSize: number;
  private atlas: GlyphAtlas | null = null;
  private readonly layers = new Map<LayerKind, { texture: WebGLTexture; count: number }>();
  private table: { texture: WebGLTexture; rows: number } | null = null;
  private written = 0;
  private isDisposed = false;

  private constructor(gl: WebGL2RenderingContext, onLost: OnBackendLost) {
    this.gl = gl;
    this.canvas = gl.canvas as OffscreenCanvas;
    this.canvas.addEventListener("webglcontextlost", () => {
      if (!this.isDisposed) onLost("The WebGL context was lost");
    });
    this.maxSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, 8192);
    this.programs = {
      background: createProgram(gl, BACKGROUND_VERTEX, FILL_FRAGMENT),
      underline: createProgram(gl, glyphVertex(false), GLYPH_FRAGMENT),
      text: createProgram(gl, glyphVertex(true), GLYPH_FRAGMENT),
      rect: createProgram(gl, RECT_VERTEX, FILL_FRAGMENT),
    };
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.SCISSOR_TEST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  static create(onLost: OnBackendLost): WebGlBackend | null {
    const gl = new OffscreenCanvas(1, 1).getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: "high-performance",
    });
    return gl && new WebGlBackend(gl, onLost);
  }

  createSurface(canvas: OffscreenCanvas): GpuSurface {
    // Before the first picture of this size is waited for.
    this.reserve(Math.min(this.maxSize, canvas.width), Math.min(this.maxSize, canvas.height));
    return new WebGlSurface(this.gl, canvas);
  }

  /** Have the shared canvas hold this much. Grown only: a new size makes the browser replace it. */
  private reserve(width: number, height: number): void {
    const { canvas } = this;
    if (canvas.width < width) canvas.width = width;
    if (canvas.height < height) canvas.height = height;
  }

  get atlasBytes(): number {
    let bytes = 0;
    for (const [kind, { count }] of this.layers) {
      bytes += count * LAYER_SIZE * LAYER_SIZE * BYTES_PER_PIXEL[kind];
    }
    return bytes;
  }

  draw(frames: readonly { surface: GpuSurface; picture: Picture }[], atlas: GlyphAtlas): void {
    this.updateAtlas(atlas);
    let batch: Placed[] = [];
    let [x, y, shelf] = [0, 0, 0];
    for (const { surface, picture } of frames) {
      if (!(surface instanceof WebGlSurface)) continue;
      const width = Math.min(this.maxSize, picture.cols * picture.metrics.cellWidth);
      const height = Math.min(this.maxSize, picture.rows * picture.metrics.cellHeight);
      if (x + width > this.maxSize) [x, y, shelf] = [0, y + shelf, 0];
      if (y + height > this.maxSize) {
        this.drawBatch(batch);
        batch = [];
        [x, y, shelf] = [0, 0, 0];
      }
      batch.push({ surface, picture, x, y, width, height });
      x += width;
      shelf = Math.max(shelf, height);
    }
    this.drawBatch(batch);
  }

  private drawBatch(batch: readonly Placed[]): void {
    if (batch.length === 0) return;
    const { canvas } = this;
    const width = Math.max(...batch.map((placed) => placed.x + placed.width));
    const height = Math.max(...batch.map((placed) => placed.y + placed.height));
    this.reserve(width, height);
    for (const placed of batch) this.drawPicture(placed);
    for (const { surface, picture, x, y, width: w, height: h } of batch) {
      const { context } = surface;
      context.drawImage(canvas, x, y, w, h, 0, 0, w, h);
      // The rest of the panel's canvas, which is larger.
      context.fillStyle = cssColor(picture.background);
      const { width: wide, height: tall } = context.canvas;
      context.fillRect(w, 0, Math.max(0, wide - w), h);
      context.fillRect(0, h, wide, Math.max(0, tall - h));
    }
  }

  private drawPicture({ surface, picture, x, y, width, height }: Placed): void {
    const { gl, programs } = this;
    const { cols, rows, metrics, cells, underlines, rects } = picture;
    const bottom = this.canvas.height - y - height;
    gl.viewport(x, bottom, width, height);
    gl.scissor(x, bottom, width, height);
    const [red, green, blue] = colorChannels(picture.background);
    gl.clearColor(red, green, blue, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const line = cols * PAINTED_WORDS;
    surface.cells.write(cells, picture.dirtyFrom * line, picture.dirtyTo * line);
    const select = ({ program, grid }: Program) => {
      gl.useProgram(program);
      gl.uniform4i(grid, cols, rows, metrics.cellWidth, metrics.cellHeight);
    };
    select(programs.background);
    surface.cells.draw(cols * rows);
    if (underlines.length > 0) {
      surface.underlines.write(underlines, 0, underlines.length);
      select(programs.underline);
      surface.underlines.draw(underlines.length / UNDERLINE_WORDS);
    }
    select(programs.text);
    surface.cells.draw(cols * rows);
    if (rects.length > 0) {
      surface.rects.write(rects, 0, rects.length);
      select(programs.rect);
      surface.rects.draw(rects.length / RECT_WORDS);
    }
  }

  private updateAtlas(atlas: GlyphAtlas): void {
    const { gl } = this;
    if (atlas !== this.atlas) {
      for (const { texture } of this.layers.values()) gl.deleteTexture(texture);
      this.layers.clear();
      this.written = 0;
      this.atlas = atlas;
    }
    for (const kind of KINDS) this.reserveLayers(kind, Math.max(1, atlas.layersOf(kind)));
    for (const upload of atlas.takeUploads()) this.upload(upload);
    this.updateTable(atlas);
  }

  private updateTable(atlas: GlyphAtlas): void {
    const { gl } = this;
    const count = atlas.glyphCount;
    const rows = Math.ceil(atlas.table.length / GLYPH_WORDS / TABLE_WIDTH);
    gl.activeTexture(gl.TEXTURE0 + UNIT.glyphs);
    if (!this.table || this.table.rows < rows) {
      if (this.table) gl.deleteTexture(this.table.texture);
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, TABLE_WIDTH, rows);
      setNearest(gl, gl.TEXTURE_2D);
      this.table = { texture, rows };
      this.written = 0;
    }
    if (count === this.written) return;
    gl.bindTexture(gl.TEXTURE_2D, this.table.texture);
    const first = Math.floor(this.written / TABLE_WIDTH);
    const last = Math.ceil(count / TABLE_WIDTH);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      first,
      TABLE_WIDTH,
      last - first,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      atlas.table,
      first * TABLE_WIDTH * GLYPH_WORDS,
    );
    this.written = count;
  }

  private reserveLayers(kind: LayerKind, count: number): void {
    const before = this.layers.get(kind);
    if (before && before.count >= count) return;
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + UNIT[kind]);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    const format = kind === "mask" ? gl.R8 : gl.RGBA8;
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, format, LAYER_SIZE, LAYER_SIZE, count);
    setNearest(gl, gl.TEXTURE_2D_ARRAY);
    if (before) {
      const framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
      for (let layer = 0; layer < before.count; layer++) {
        const { COLOR_ATTACHMENT0, READ_FRAMEBUFFER, TEXTURE_2D_ARRAY } = gl;
        gl.framebufferTextureLayer(READ_FRAMEBUFFER, COLOR_ATTACHMENT0, before.texture, 0, layer);
        gl.copyTexSubImage3D(TEXTURE_2D_ARRAY, 0, 0, 0, layer, 0, 0, LAYER_SIZE, LAYER_SIZE);
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(before.texture);
    }
    this.layers.set(kind, { texture, count });
  }

  private upload({ kind, layer, x, y, width, height, data }: GlyphUpload): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + UNIT[kind]);
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      x,
      y,
      layer,
      width,
      height,
      1,
      kind === "mask" ? gl.RED : gl.RGBA,
      gl.UNSIGNED_BYTE,
      data,
    );
  }

  dispose(): void {
    this.isDisposed = true;
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

function setNearest(gl: WebGL2RenderingContext, target: GLenum): void {
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
}

function createProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Could not create a shader");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    const logs = gl.getAttachedShaders(program)?.map((shader) => gl.getShaderInfoLog(shader));
    throw new Error(`Could not build a shader: ${gl.getProgramInfoLog(program)} ${logs}`);
  }
  gl.useProgram(program);
  gl.uniform1i(gl.getUniformLocation(program, "glyphs"), UNIT.glyphs);
  gl.uniform1i(gl.getUniformLocation(program, "masks"), UNIT.mask);
  gl.uniform1i(gl.getUniformLocation(program, "colored"), UNIT.color);
  return { program, grid: gl.getUniformLocation(program, "grid") };
}
