/**
 * WebGPU rendering backend for the window terminal render worker.
 *
 * - Owns ONE `GPUDevice`, ONE render pipeline, ONE shared 2048x2048 RGBA8 glyph atlas texture
 *   (16 MB), and configures each visible panel's transferred `OffscreenCanvas` directly as a
 *   `GPUCanvasContext` — zero intermediate copies, zero context cap!
 * - Renders any terminal in ONE instanced draw call.
 * - Handles `device.lost` cleanly by invoking `onDeviceLost` so the worker can rebuild and resync.
 */
import { INSTANCE_BYTES } from "./cell-instance-builder";
import { ATLAS_SIZE, type GlyphAtlas } from "./glyph-atlas";

const TERMINAL_CELL_WGSL = /* wgsl */ `
struct Uniforms {
  canvasSize: vec2<f32>,
  cellSize: vec2<f32>,
  atlasSize: f32,
  dpr: f32,
  _pad0: f32,
  _pad1: f32,
};

struct CellInstance {
  gridXY: u32,
  bgRgba: u32,
  fgRgba: u32,
  uvXY: u32,
  uvWH: u32,
  spanFlags: u32,
  cursorRgba: u32,
  cursorAccentRgba: u32,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> instances: array<CellInstance>;
@group(0) @binding(2) var atlasSampler: sampler;
@group(0) @binding(3) var atlasTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localPx: vec2<f32>,
  @location(1) quadSize: vec2<f32>,
  @location(2) @interpolate(flat) bgColor: vec4<f32>,
  @location(3) @interpolate(flat) fgColor: vec4<f32>,
  @location(4) @interpolate(flat) uvOrigin: vec2<f32>,
  @location(5) @interpolate(flat) uvSize: vec2<f32>,
  @location(6) @interpolate(flat) flags: u32,
  @location(7) @interpolate(flat) cursorColor: vec4<f32>,
  @location(8) @interpolate(flat) cursorAccent: vec4<f32>,
};

fn unpackRgba(packed: u32) -> vec4<f32> {
  return vec4<f32>(
    f32(packed & 0xffu) / 255.0,
    f32((packed >> 8u) & 0xffu) / 255.0,
    f32((packed >> 16u) & 0xffu) / 255.0,
    f32((packed >> 24u) & 0xffu) / 255.0,
  );
}

@vertex
fn vsMain(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VsOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 1.0),
  );
  let corner = corners[vid];
  let inst = instances[iid];
  let gx = f32(inst.gridXY & 0xffffu);
  let gy = f32((inst.gridXY >> 16u) & 0xffffu);
  let span = f32(inst.spanFlags & 0xffffu);
  let flags = (inst.spanFlags >> 16u) & 0xffffu;

  let quadSize = vec2<f32>(u.cellSize.x * span, u.cellSize.y);
  let originPx = vec2<f32>(gx * u.cellSize.x, gy * u.cellSize.y);
  let px = originPx + corner * quadSize;

  let ndcX = (px.x / u.canvasSize.x) * 2.0 - 1.0;
  let ndcY = 1.0 - (px.y / u.canvasSize.y) * 2.0;

  var out: VsOut;
  out.pos = vec4<f32>(ndcX, ndcY, 0.0, 1.0);
  out.localPx = corner * quadSize;
  out.quadSize = quadSize;
  out.bgColor = unpackRgba(inst.bgRgba);
  out.fgColor = unpackRgba(inst.fgRgba);
  out.uvOrigin = vec2<f32>(f32(inst.uvXY & 0xffffu), f32((inst.uvXY >> 16u) & 0xffffu));
  out.uvSize = vec2<f32>(f32(inst.uvWH & 0xffffu), f32((inst.uvWH >> 16u) & 0xffffu));
  out.flags = flags;
  out.cursorColor = unpackRgba(inst.cursorRgba);
  out.cursorAccent = unpackRgba(inst.cursorAccentRgba);
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  var color = in.bgColor.rgb;
  var textTint = in.fgColor.rgb;

  let hasGlyph = (in.flags & 1u) != 0u;
  let isColorEmoji = (in.flags & 2u) != 0u;
  let hasUnderline = (in.flags & 4u) != 0u;
  let hasCurly = (in.flags & 8u) != 0u;
  let hasStrike = (in.flags & 16u) != 0u;
  let hasOverline = (in.flags & 32u) != 0u;
  let cursorBlock = (in.flags & 64u) != 0u;
  let cursorBar = (in.flags & 128u) != 0u;
  let cursorUnderline = (in.flags & 256u) != 0u;
  let cursorHollow = (in.flags & 512u) != 0u;

  if (cursorBlock) {
    color = in.cursorColor.rgb;
    textTint = in.cursorAccent.rgb;
  }

  // Always sample atlas in uniform control flow (WebGPU requires uniform control flow for textureSample)
  let uv = (in.uvOrigin + min(in.localPx, max(in.uvSize - vec2<f32>(0.5), vec2<f32>(0.0)))) / u.atlasSize;
  let texel = textureSample(atlasTex, atlasSampler, uv);

  if (hasGlyph) {
    if (isColorEmoji) {
      color = mix(color, texel.rgb, texel.a);
    } else {
      color = mix(color, textTint, texel.a);
    }
  }

  let lineThick = max(1.0, round(u.dpr));
  if (hasUnderline) {
    let ulY = in.quadSize.y - lineThick * 2.0;
    if (in.localPx.y >= ulY && in.localPx.y < ulY + lineThick) {
      color = textTint;
    }
  }
  if (hasCurly) {
    let wave = sin(in.localPx.x * 1.1) * lineThick * 0.8;
    let cy = in.quadSize.y - lineThick * 2.0 + wave;
    if (abs(in.localPx.y - cy) <= lineThick * 0.6) {
      color = textTint;
    }
  }
  if (hasStrike) {
    let midY = in.quadSize.y * 0.52;
    if (abs(in.localPx.y - midY) < lineThick * 0.55) {
      color = textTint;
    }
  }
  if (hasOverline && in.localPx.y < lineThick) {
    color = textTint;
  }

  let curThick = max(2.0, round(u.dpr * 2.0));
  if (cursorBar && in.localPx.x < curThick) {
    color = in.cursorColor.rgb;
  }
  if (cursorUnderline && in.localPx.y >= in.quadSize.y - curThick) {
    color = in.cursorColor.rgb;
  }
  if (cursorHollow) {
    if (
      in.localPx.x < lineThick ||
      in.localPx.x >= in.quadSize.x - lineThick ||
      in.localPx.y < lineThick ||
      in.localPx.y >= in.quadSize.y - lineThick
    ) {
      color = in.cursorColor.rgb;
    }
  }

  return vec4<f32>(color, 1.0);
}
`;

export interface GpuRenderSurface {
  terminalId: string;
  canvas: OffscreenCanvas;
  width: number;
  height: number;
}

export interface GpuBackend {
  readonly kind: "webgpu" | "webgl2";
  readonly deviceCount: number;
  registerSurface(terminalId: string, canvas: OffscreenCanvas, width: number, height: number): void;
  resizeSurface(terminalId: string, width: number, height: number): void;
  unregisterSurface(terminalId: string): void;
  syncAtlas(atlas: GlyphAtlas): void;
  renderTerminal(
    terminalId: string,
    bgRgba: number,
    cellWidthPx: number,
    cellHeightPx: number,
    dpr: number,
    instances: Uint32Array,
    instanceCount: number,
  ): void;
  /** Trigger simulated device loss for fault-injection test C6. */
  simulateDeviceLoss(): void;
  dispose(): void;
}

export async function createWebGpuBackend(onDeviceLost: () => void): Promise<GpuBackend | null> {
  const nav = navigator as Navigator & { gpu?: GPU };
  if (!nav.gpu) return null;
  const adapter = await nav.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const format = nav.gpu.getPreferredCanvasFormat();

  let lost = false;
  void device.lost.then(() => {
    if (lost) return;
    lost = true;
    onDeviceLost();
  });

  const shaderModule = device.createShaderModule({ code: TERMINAL_CELL_WGSL });
  const pipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: shaderModule, entryPoint: "vsMain" },
    fragment: { module: shaderModule, entryPoint: "fsMain", targets: [{ format }] },
    primitive: { topology: "triangle-list" },
  });

  const atlasTexture = device.createTexture({
    size: { width: ATLAS_SIZE, height: ATLAS_SIZE },
    format: "rgba8unorm",
    usage:
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_DST |
      GPUTextureUsage.RENDER_ATTACHMENT,
  });

  const atlasSampler = device.createSampler({ magFilter: "nearest", minFilter: "nearest" });

  const uniformBuffer = device.createBuffer({
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const uniformData = new Float32Array(8);

  // Storage buffer grown on demand to hold the largest terminal's cell instances
  let instanceBufferCapacity = 8192 * INSTANCE_BYTES;
  let instanceBuffer = device.createBuffer({
    size: instanceBufferCapacity,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });

  const makeBindGroup = () =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: { buffer: instanceBuffer } },
        { binding: 2, resource: atlasSampler },
        { binding: 3, resource: atlasTexture.createView() },
      ],
    });
  let bindGroup = makeBindGroup();

  const surfaces = new Map<
    string,
    {
      canvas: OffscreenCanvas;
      context: GPUCanvasContext;
      width: number;
      height: number;
      pendingWidth: number;
      pendingHeight: number;
    }
  >();

  return {
    kind: "webgpu",
    deviceCount: 1,

    registerSurface(terminalId, canvas, width, height) {
      const w = Math.max(1, Math.round(width));
      const h = Math.max(1, Math.round(height));
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext("webgpu");
      if (!context) throw new Error(`Could not acquire WebGPU context for ${terminalId}`);
      context.configure({ device, format, alphaMode: "opaque" });
      surfaces.set(terminalId, {
        canvas,
        context,
        width: w,
        height: h,
        pendingWidth: w,
        pendingHeight: h,
      });
    },

    resizeSurface(terminalId, width, height) {
      const s = surfaces.get(terminalId);
      if (!s) return;
      s.pendingWidth = Math.max(1, Math.round(width));
      s.pendingHeight = Math.max(1, Math.round(height));
    },

    unregisterSurface(terminalId) {
      const s = surfaces.get(terminalId);
      if (s) {
        try {
          s.context.unconfigure();
        } catch {
          // ignore
        }
        surfaces.delete(terminalId);
      }
    },

    syncAtlas(atlas) {
      if (lost) return;
      const { full, rects } = atlas.consumeUploads();
      if (full) {
        device.queue.copyExternalImageToTexture(
          { source: atlas.canvas },
          { texture: atlasTexture },
          { width: ATLAS_SIZE, height: ATLAS_SIZE },
        );
        return;
      }
      for (const r of rects) {
        if (r.w <= 0 || r.h <= 0) continue;
        device.queue.copyExternalImageToTexture(
          { source: atlas.canvas, origin: { x: r.x, y: r.y } },
          { texture: atlasTexture, origin: { x: r.x, y: r.y } },
          { width: r.w, height: r.h },
        );
      }
    },

    renderTerminal(terminalId, bgRgba, cellWidthPx, cellHeightPx, dpr, instances, instanceCount) {
      if (lost) return;
      const s = surfaces.get(terminalId);
      if (!s) return;
      // Apply deferred resize right before drawing so the backing buffer never clears blank
      if (s.width !== s.pendingWidth || s.height !== s.pendingHeight) {
        s.width = s.pendingWidth;
        s.height = s.pendingHeight;
        s.canvas.width = s.width;
        s.canvas.height = s.height;
        s.context.configure({ device, format, alphaMode: "opaque" });
      }
      if (s.width === 0 || s.height === 0) return;

      const byteLen = instanceCount * INSTANCE_BYTES;
      if (byteLen > instanceBufferCapacity) {
        instanceBuffer.destroy();
        instanceBufferCapacity = Math.max(byteLen * 2, 16384 * INSTANCE_BYTES);
        instanceBuffer = device.createBuffer({
          size: instanceBufferCapacity,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        bindGroup = makeBindGroup();
      }

      uniformData[0] = s.width;
      uniformData[1] = s.height;
      uniformData[2] = cellWidthPx;
      uniformData[3] = cellHeightPx;
      uniformData[4] = ATLAS_SIZE;
      uniformData[5] = dpr;
      device.queue.writeBuffer(uniformBuffer, 0, uniformData);

      if (instanceCount > 0) {
        device.queue.writeBuffer(
          instanceBuffer,
          0,
          instances.buffer,
          instances.byteOffset,
          byteLen,
        );
      }

      const clearR = (bgRgba & 0xff) / 255;
      const clearG = ((bgRgba >>> 8) & 0xff) / 255;
      const clearB = ((bgRgba >>> 16) & 0xff) / 255;

      const textureView = s.context.getCurrentTexture().createView();
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: textureView,
            loadOp: "clear",
            storeOp: "store",
            clearValue: { r: clearR, g: clearG, b: clearB, a: 1 },
          },
        ],
      });
      if (instanceCount > 0) {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(6, instanceCount);
      }
      pass.end();
      device.queue.submit([encoder.finish()]);
    },

    simulateDeviceLoss() {
      device.destroy();
    },

    dispose() {
      lost = true;
      for (const s of surfaces.values()) {
        try {
          s.context.unconfigure();
        } catch {
          // ignore
        }
      }
      surfaces.clear();
      try {
        instanceBuffer.destroy();
        uniformBuffer.destroy();
        atlasTexture.destroy();
        device.destroy();
      } catch {
        // ignore
      }
    },
  };
}
