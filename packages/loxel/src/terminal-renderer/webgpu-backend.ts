/** Draws terminals with WebGPU: one device, with a canvas context for each panel. */
import {
  type GlyphAtlas,
  GLYPH_WORDS,
  type GlyphUpload,
  LAYER_SIZE,
  type LayerKind,
  BYTES_PER_PIXEL,
} from "./glyph-atlas";
import {
  colorChannels,
  type GpuBackend,
  type GpuSurface,
  makeRoom,
  type OnBackendLost,
  type Picture,
  RECT_WORDS,
} from "./gpu-backend";
import { PAINTED_WORDS, UNDERLINE_WORDS } from "./row-painter";

const SHADER = /* wgsl */ `
struct Frame {
  // Columns and rows, then the size of a cell in pixels.
  grid: vec4u,
}
@group(0) @binding(0) var<uniform> frame: Frame;
// Three words a cell, underline or rectangle, by pipeline.
@group(0) @binding(1) var<storage, read> items: array<u32>;
@group(1) @binding(0) var<storage, read> glyphs: array<vec4u>;
@group(1) @binding(1) var masks: texture_2d_array<f32>;
@group(1) @binding(2) var colored: texture_2d_array<f32>;

struct Fill {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) color: vec4f,
}
struct Glyph {
  @builtin(position) position: vec4f,
  @location(0) texel: vec2f,
  @location(1) @interpolate(flat) color: vec4f,
  @location(2) @interpolate(flat) layer: u32,
}

fn corner(vertex: u32) -> vec2f {
  return vec2f(f32(vertex & 1u), f32(vertex >> 1u));
}
// Pixels from the canvas's top left corner to clip space.
fn place(pixel: vec2f) -> vec4f {
  let size = vec2f(frame.grid.xy * frame.grid.zw);
  return vec4f(pixel.x / size.x * 2.0 - 1.0, 1.0 - pixel.y / size.y * 2.0, 0.0, 1.0);
}

@vertex fn backgroundVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) cell: u32) -> Fill {
  let packed = items[cell * 3u + 2u];
  var out: Fill;
  out.color = unpack4x8unorm(packed);
  let at = vec2f(f32(cell % frame.grid.x), f32(cell / frame.grid.x));
  // A cell without a color has no area.
  let size = select(vec2f(0.0), corner(vertex), packed != 0u);
  out.position = place((at + size) * vec2f(frame.grid.zw));
  return out;
}

@vertex fn rectVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) index: u32) -> Fill {
  let origin = items[index * 3u];
  let size = items[index * 3u + 1u];
  var out: Fill;
  out.color = unpack4x8unorm(items[index * 3u + 2u]);
  let area = vec2f(f32(size & 0xffffu), f32(size >> 16u));
  out.position = place(vec2f(f32(origin & 0xffffu), f32(origin >> 16u)) + corner(vertex) * area);
  return out;
}

@fragment fn fillFragment(in: Fill) -> @location(0) vec4f {
  return vec4f(in.color.rgb * in.color.a, in.color.a);
}

fn glyphQuad(vertex: u32, index: u32, cell: vec2u, clipLeft: bool, color: u32) -> Glyph {
  let glyph = glyphs[index];
  let size = vec2f(f32(glyph.y & 0xffffu), f32(glyph.y >> 16u));
  let offset = vec2f(f32(glyph.z & 0xffffu) - 32768.0, f32(glyph.z >> 16u) - 32768.0);
  var cut = vec2f(0.0);
  if (clipLeft && offset.x < 0.0) { cut.x = min(-offset.x, size.x); }
  let inside = cut + corner(vertex) * (size - cut);
  var out: Glyph;
  out.position = place(vec2f(cell * frame.grid.zw) + offset + inside);
  out.texel = vec2f(f32(glyph.x & 0xffffu), f32(glyph.x >> 16u)) + inside;
  out.color = unpack4x8unorm(color);
  out.layer = glyph.w;
  return out;
}

@vertex fn textVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) cell: u32) -> Glyph {
  let word = items[cell * 3u];
  let at = vec2u(cell % frame.grid.x, cell / frame.grid.x);
  return glyphQuad(vertex, word & 0x7fffffffu, at, word >> 31u == 1u, items[cell * 3u + 1u]);
}

@vertex fn underlineVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) index: u32) -> Glyph {
  let at = items[index * 3u];
  return glyphQuad(vertex, items[index * 3u + 1u], vec2u(at & 0xffffu, at >> 16u), false, items[index * 3u + 2u]);
}

@fragment fn glyphFragment(in: Glyph) -> @location(0) vec4f {
  let texel = vec2i(floor(in.texel));
  let layer = i32(in.layer & 0xffu);
  if ((in.layer & 0x100u) != 0u) {
    return textureLoad(colored, texel, layer, 0) * in.color.a;
  }
  let alpha = textureLoad(masks, texel, layer, 0).r * in.color.a;
  return vec4f(in.color.rgb * alpha, alpha);
}
`;

const FORMATS = { mask: "r8unorm", color: "rgba8unorm" } as const;
const KINDS = ["mask", "color"] as const satisfies LayerKind[];

/** A storage buffer that grows, and the bind group that shows it to the shaders. */
class ItemBuffer {
  private buffer: GPUBuffer | null = null;
  private group: GPUBindGroup | null = null;

  constructor(
    private readonly device: GPUDevice,
    private readonly layout: GPUBindGroupLayout,
    private readonly frame: GPUBuffer,
  ) {}

  /** Whether the buffer was just made, and so holds nothing yet. */
  reserve(bytes: number): boolean {
    if (this.buffer && this.buffer.size >= bytes) return false;
    this.buffer?.destroy();
    this.buffer = this.device.createBuffer({
      size: Math.max(256, Math.ceil((bytes * 5) / 4 / 4) * 4),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.group = this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.frame } },
        { binding: 1, resource: { buffer: this.buffer } },
      ],
    });
    return true;
  }

  write(words: Uint32Array<ArrayBuffer>, from: number, to: number): void {
    if (to > from) this.device.queue.writeBuffer(this.buffer!, from * 4, words, from, to - from);
  }

  bind(pass: GPURenderPassEncoder): void {
    pass.setBindGroup(0, this.group);
  }

  destroy(): void {
    this.buffer?.destroy();
  }
}

class WebGpuSurface implements GpuSurface {
  readonly context: GPUCanvasContext;
  private readonly frame: GPUBuffer;
  readonly cells: ItemBuffer;
  readonly underlines: ItemBuffer;
  readonly rects: ItemBuffer;
  private grid = "";

  constructor(
    private readonly device: GPUDevice,
    private readonly canvas: OffscreenCanvas,
    layout: GPUBindGroupLayout,
    format: GPUTextureFormat,
  ) {
    const context = canvas.getContext("webgpu");
    if (!context) throw new Error("The canvas has no WebGPU context");
    this.context = context;
    context.configure({ device, format, alphaMode: "opaque" });
    this.frame = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.cells = new ItemBuffer(device, layout, this.frame);
    this.underlines = new ItemBuffer(device, layout, this.frame);
    this.rects = new ItemBuffer(device, layout, this.frame);
  }

  resize(width: number, height: number): void {
    makeRoom(this.canvas, width, height);
  }

  setGrid({ cols, rows, metrics }: Picture): void {
    const grid = [cols, rows, metrics.cellWidth, metrics.cellHeight];
    const key = grid.join(",");
    if (key === this.grid) return;
    this.grid = key;
    this.device.queue.writeBuffer(this.frame, 0, new Uint32Array(grid));
  }

  dispose(): void {
    // Shrunk and cleared, so that whoever gets the canvas next does not show this picture first.
    Object.assign(this.canvas, { width: 1, height: 1 });
    const encoder = this.device.createCommandEncoder();
    const view = this.context.getCurrentTexture().createView();
    const cleared = { view, loadOp: "clear", storeOp: "store" } as const;
    encoder.beginRenderPass({ colorAttachments: [cleared] }).end();
    this.device.queue.submit([encoder.finish()]);
    this.frame.destroy();
    for (const items of [this.cells, this.underlines, this.rects]) items.destroy();
  }
}

/** The glyph atlas on the GPU: its layers and its table. */
class AtlasTextures {
  private readonly textures = new Map<LayerKind, GPUTexture>();
  private table: GPUBuffer | null = null;
  private written = 0;
  private group: GPUBindGroup | null = null;

  constructor(
    private readonly device: GPUDevice,
    private readonly layout: GPUBindGroupLayout,
  ) {}

  get bytes(): number {
    let bytes = 0;
    for (const [kind, texture] of this.textures) {
      bytes += texture.depthOrArrayLayers * LAYER_SIZE * LAYER_SIZE * BYTES_PER_PIXEL[kind];
    }
    return bytes;
  }

  /** Bring in what was rasterized since the last frame. */
  update(atlas: GlyphAtlas): void {
    for (const kind of KINDS) this.reserveLayers(kind, Math.max(1, atlas.layersOf(kind)));
    for (const upload of atlas.takeUploads()) this.upload(upload);
    const words = atlas.glyphCount * GLYPH_WORDS;
    const bytes = atlas.table.byteLength;
    if (!this.table || this.table.size < bytes) {
      this.table?.destroy();
      this.table = this.device.createBuffer({
        size: bytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.written = 0;
      this.group = null;
    }
    if (words > this.written) {
      const { queue } = this.device;
      const table = atlas.table as Uint32Array<ArrayBuffer>;
      queue.writeBuffer(this.table, this.written * 4, table, this.written, words - this.written);
      this.written = words;
    }
  }

  bind(pass: GPURenderPassEncoder): void {
    this.group ??= this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.table! } },
        ...KINDS.map((kind, index) => ({
          binding: index + 1,
          resource: this.textures.get(kind)!.createView({ dimension: "2d-array" }),
        })),
      ],
    });
    pass.setBindGroup(1, this.group);
  }

  private reserveLayers(kind: LayerKind, layers: number): void {
    const before = this.textures.get(kind);
    if (before && before.depthOrArrayLayers >= layers) return;
    const texture = this.device.createTexture({
      size: [LAYER_SIZE, LAYER_SIZE, layers],
      format: FORMATS[kind],
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
    });
    if (before) {
      const encoder = this.device.createCommandEncoder();
      const size = [LAYER_SIZE, LAYER_SIZE, before.depthOrArrayLayers];
      encoder.copyTextureToTexture({ texture: before }, { texture }, size);
      this.device.queue.submit([encoder.finish()]);
      before.destroy();
    }
    this.textures.set(kind, texture);
    this.group = null;
  }

  private upload({ kind, layer, x, y, width, height, data }: GlyphUpload): void {
    this.device.queue.writeTexture(
      { texture: this.textures.get(kind)!, origin: [x, y, layer] },
      data,
      { bytesPerRow: width * BYTES_PER_PIXEL[kind], rowsPerImage: height },
      [width, height, 1],
    );
  }

  destroy(): void {
    for (const texture of this.textures.values()) texture.destroy();
    this.table?.destroy();
  }
}

type Pipelines = Record<"background" | "underline" | "text" | "rect", GPURenderPipeline>;

export class WebGpuBackend implements GpuBackend {
  readonly kind = "webgpu";
  private readonly format = navigator.gpu.getPreferredCanvasFormat();
  private readonly itemLayout: GPUBindGroupLayout;
  private readonly atlasLayout: GPUBindGroupLayout;
  private readonly pipelines: Pipelines;
  private textures: AtlasTextures;
  /** The atlas `textures` mirrors. */
  private atlas: GlyphAtlas | null = null;
  private isDisposed = false;

  private constructor(
    private readonly device: GPUDevice,
    onLost: OnBackendLost,
    onError: (message: string) => void,
  ) {
    const { VERTEX, FRAGMENT } = GPUShaderStage;
    this.itemLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: VERTEX, buffer: { type: "uniform" } },
        { binding: 1, visibility: VERTEX, buffer: { type: "read-only-storage" } },
      ],
    });
    const layered = { viewDimension: "2d-array", sampleType: "unfilterable-float" } as const;
    this.atlasLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 1, visibility: FRAGMENT, texture: layered },
        { binding: 2, visibility: FRAGMENT, texture: layered },
      ],
    });
    this.pipelines = this.createPipelines();
    this.textures = new AtlasTextures(device, this.atlasLayout);
    device.addEventListener("uncapturederror", ({ error }) => onError(error.message));
    void device.lost.then(({ reason, message }) => {
      if (!this.isDisposed) onLost(`${reason}: ${message}`);
    });
  }

  /** Null where WebGPU is missing or runs in software. */
  static async create(
    onLost: OnBackendLost,
    onError: (message: string) => void,
  ): Promise<WebGpuBackend | null> {
    if (!("gpu" in navigator)) return null;
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter || adapter.info.isFallbackAdapter) return null;
    const device = await adapter.requestDevice();
    device.pushErrorScope("validation");
    const backend = new WebGpuBackend(device, onLost, onError);
    const error = await device.popErrorScope();
    if (!error) return backend;
    backend.dispose();
    throw new Error(error.message);
  }

  createSurface(canvas: OffscreenCanvas): GpuSurface {
    return new WebGpuSurface(this.device, canvas, this.itemLayout, this.format);
  }

  get atlasBytes(): number {
    return this.textures.bytes;
  }

  draw(frames: readonly { surface: GpuSurface; picture: Picture }[], atlas: GlyphAtlas): void {
    if (atlas !== this.atlas) {
      this.textures.destroy();
      this.textures = new AtlasTextures(this.device, this.atlasLayout);
      this.atlas = atlas;
    }
    this.textures.update(atlas);
    const encoder = this.device.createCommandEncoder();
    for (const { surface, picture } of frames) {
      if (surface instanceof WebGpuSurface) this.encode(encoder, surface, picture);
    }
    this.device.queue.submit([encoder.finish()]);
  }

  private encode(encoder: GPUCommandEncoder, surface: WebGpuSurface, picture: Picture): void {
    const { cols, rows, metrics, cells, underlines, rects } = picture;
    surface.setGrid(picture);
    const line = cols * PAINTED_WORDS;
    const isNew = surface.cells.reserve(rows * line * 4);
    surface.cells.write(
      cells,
      isNew ? 0 : picture.dirtyFrom * line,
      isNew ? rows * line : picture.dirtyTo * line,
    );
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: surface.context.getCurrentTexture().createView(),
          loadOp: "clear",
          storeOp: "store",
          clearValue: [...colorChannels(picture.background), 1],
        },
      ],
    });
    const [width, height] = [cols * metrics.cellWidth, rows * metrics.cellHeight];
    pass.setViewport(0, 0, width, height, 0, 1);
    pass.setScissorRect(0, 0, width, height);
    this.textures.bind(pass);
    surface.cells.bind(pass);
    pass.setPipeline(this.pipelines.background);
    pass.draw(4, cols * rows);
    if (underlines.length > 0) {
      surface.underlines.reserve(underlines.byteLength);
      surface.underlines.write(underlines, 0, underlines.length);
      surface.underlines.bind(pass);
      pass.setPipeline(this.pipelines.underline);
      pass.draw(4, underlines.length / UNDERLINE_WORDS);
      surface.cells.bind(pass);
    }
    pass.setPipeline(this.pipelines.text);
    pass.draw(4, cols * rows);
    if (rects.length > 0) {
      surface.rects.reserve(rects.byteLength);
      surface.rects.write(rects, 0, rects.length);
      surface.rects.bind(pass);
      pass.setPipeline(this.pipelines.rect);
      pass.draw(4, rects.length / RECT_WORDS);
    }
    pass.end();
  }

  private createPipelines(): Pipelines {
    const module = this.device.createShaderModule({ code: SHADER });
    const layout = this.device.createPipelineLayout({
      bindGroupLayouts: [this.itemLayout, this.atlasLayout],
    });
    const over = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const;
    const create = (vertex: string, fragment: string) =>
      this.device.createRenderPipeline({
        layout,
        vertex: { module, entryPoint: vertex },
        fragment: {
          module,
          entryPoint: fragment,
          targets: [{ format: this.format, blend: { color: over, alpha: over } }],
        },
        primitive: { topology: "triangle-strip" },
      });
    return {
      background: create("backgroundVertex", "fillFragment"),
      underline: create("underlineVertex", "glyphFragment"),
      text: create("textVertex", "glyphFragment"),
      rect: create("rectVertex", "fillFragment"),
    };
  }

  dispose(): void {
    this.isDisposed = true;
    this.device.destroy();
  }
}
