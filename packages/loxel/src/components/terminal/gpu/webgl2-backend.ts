/**
 * WebGL2 shared-context fallback backend for the window terminal render worker.
 *
 * - Owns ONE shared `OffscreenCanvas` with ONE `WebGL2RenderingContext` for the entire window
 *   (`B10: 1 context, 0 fallbacks`), plus ONE shared 2048x2048 RGBA8 glyph atlas texture (16 MB).
 * - Renders each dirty terminal into the shared WebGL2 canvas in ONE instanced draw call and
 *   presents zero-copy via `sharedCanvas.transferToImageBitmap()` -> panel's
 *   `ImageBitmapRenderingContext.transferFromImageBitmap(bitmap)` (E5, B17).
 * - Handles `webglcontextlost` by notifying the worker to rebuild and resync (C6).
 */
import { INSTANCE_BYTES } from "./cell-instance-builder";
import { ATLAS_SIZE } from "./glyph-atlas";
import type { GpuBackend } from "./webgpu-backend";

const VERT_SRC = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in uvec4 aInst0; // gridXY, bgRgba, fgRgba, uvXY
layout(location = 1) in uvec4 aInst1; // uvWH, spanFlags, cursorRgba, cursorAccentRgba

uniform vec2 uCanvasSize;
uniform vec2 uCellSize;

out vec2 vLocalPx;
out vec2 vQuadSize;
flat out vec4 vBgColor;
flat out vec4 vFgColor;
flat out vec2 vUvOrigin;
flat out vec2 vUvSize;
flat out uint vFlags;
flat out vec4 vCursorColor;
flat out vec4 vCursorAccent;

vec4 unpackRgba(uint p) {
  return vec4(
    float(p & 0xffu) / 255.0,
    float((p >> 8u) & 0xffu) / 255.0,
    float((p >> 16u) & 0xffu) / 255.0,
    float((p >> 24u) & 0xffu) / 255.0
  );
}

void main() {
  vec2 corners[6] = vec2[6](
    vec2(0.0, 0.0),
    vec2(1.0, 0.0),
    vec2(0.0, 1.0),
    vec2(1.0, 0.0),
    vec2(1.0, 1.0),
    vec2(0.0, 1.0)
  );
  vec2 corner = corners[gl_VertexID];
  float gx = float(aInst0.x & 0xffffu);
  float gy = float((aInst0.x >> 16u) & 0xffffu);
  float span = float(aInst1.y & 0xffffu);
  uint flags = (aInst1.y >> 16u) & 0xffffu;

  vec2 quadSize = vec2(uCellSize.x * span, uCellSize.y);
  vec2 px = vec2(gx * uCellSize.x, gy * uCellSize.y) + corner * quadSize;

  float ndcX = (px.x / uCanvasSize.x) * 2.0 - 1.0;
  float ndcY = 1.0 - (px.y / uCanvasSize.y) * 2.0;

  gl_Position = vec4(ndcX, ndcY, 0.0, 1.0);
  vLocalPx = corner * quadSize;
  vQuadSize = quadSize;
  vBgColor = unpackRgba(aInst0.y);
  vFgColor = unpackRgba(aInst0.z);
  vUvOrigin = vec2(float(aInst0.w & 0xffffu), float((aInst0.w >> 16u) & 0xffffu));
  vUvSize = vec2(float(aInst1.x & 0xffffu), float((aInst1.x >> 16u) & 0xffffu));
  vFlags = flags;
  vCursorColor = unpackRgba(aInst1.z);
  vCursorAccent = unpackRgba(aInst1.w);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uAtlasTex;
uniform float uAtlasSize;
uniform float uDpr;

in vec2 vLocalPx;
in vec2 vQuadSize;
flat in vec4 vBgColor;
flat in vec4 vFgColor;
flat in vec2 vUvOrigin;
flat in vec2 vUvSize;
flat in uint vFlags;
flat in vec4 vCursorColor;
flat in vec4 vCursorAccent;

out vec4 outColor;

void main() {
  vec3 color = vBgColor.rgb;
  vec3 textTint = vFgColor.rgb;

  bool hasGlyph = (vFlags & 1u) != 0u;
  bool isColorEmoji = (vFlags & 2u) != 0u;
  bool hasUnderline = (vFlags & 4u) != 0u;
  bool hasCurly = (vFlags & 8u) != 0u;
  bool hasStrike = (vFlags & 16u) != 0u;
  bool hasOverline = (vFlags & 32u) != 0u;
  bool cursorBlock = (vFlags & 64u) != 0u;
  bool cursorBar = (vFlags & 128u) != 0u;
  bool cursorUnderline = (vFlags & 256u) != 0u;
  bool cursorHollow = (vFlags & 512u) != 0u;

  if (cursorBlock) {
    color = vCursorColor.rgb;
    textTint = vCursorAccent.rgb;
  }

  if (hasGlyph) {
    vec2 uv = (vUvOrigin + min(vLocalPx, max(vUvSize - vec2(0.5), vec2(0.0)))) / uAtlasSize;
    vec4 texel = texture(uAtlasTex, uv);
    if (isColorEmoji) {
      color = mix(color, texel.rgb, texel.a);
    } else {
      color = mix(color, textTint, texel.a);
    }
  }

  float lineThick = max(1.0, floor(uDpr + 0.5));
  if (hasUnderline) {
    float ulY = vQuadSize.y - lineThick * 2.0;
    if (vLocalPx.y >= ulY && vLocalPx.y < ulY + lineThick) {
      color = textTint;
    }
  }
  if (hasCurly) {
    float wave = sin(vLocalPx.x * 1.1) * lineThick * 0.8;
    float cy = vQuadSize.y - lineThick * 2.0 + wave;
    if (abs(vLocalPx.y - cy) <= lineThick * 0.6) {
      color = textTint;
    }
  }
  if (hasStrike) {
    float midY = vQuadSize.y * 0.52;
    if (abs(vLocalPx.y - midY) < lineThick * 0.55) {
      color = textTint;
    }
  }
  if (hasOverline && vLocalPx.y < lineThick) {
    color = textTint;
  }

  float curThick = max(2.0, floor(uDpr * 2.0 + 0.5));
  if (cursorBar && vLocalPx.x < curThick) {
    color = vCursorColor.rgb;
  }
  if (cursorUnderline && vLocalPx.y >= vQuadSize.y - curThick) {
    color = vCursorColor.rgb;
  }
  if (cursorHollow) {
    if (
      vLocalPx.x < lineThick ||
      vLocalPx.x >= vQuadSize.x - lineThick ||
      vLocalPx.y < lineThick ||
      vLocalPx.y >= vQuadSize.y - lineThick
    ) {
      color = vCursorColor.rgb;
    }
  }

  outColor = vec4(color, 1.0);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Failed to create WebGL2 shader");
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? "unknown error";
    gl.deleteShader(shader);
    throw new Error(`WebGL2 shader compile failed: ${info}`);
  }
  return shader;
}

export function createWebGl2Backend(onContextLost: () => void): GpuBackend | null {
  const sharedCanvas = new OffscreenCanvas(256, 256);
  const gl = sharedCanvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "high-performance",
  });
  if (!gl) return null;

  let lost = false;
  sharedCanvas.addEventListener("webglcontextlost", (ev) => {
    ev.preventDefault();
    if (lost) return;
    lost = true;
    onContextLost();
  });

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  const program = gl.createProgram();
  if (!program) throw new Error("Failed to create WebGL2 program");
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`WebGL2 program link failed: ${gl.getProgramInfoLog(program)}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  const uCanvasSize = gl.getUniformLocation(program, "uCanvasSize");
  const uCellSize = gl.getUniformLocation(program, "uCellSize");
  const uAtlasTex = gl.getUniformLocation(program, "uAtlasTex");
  const uAtlasSize = gl.getUniformLocation(program, "uAtlasSize");
  const uDpr = gl.getUniformLocation(program, "uDpr");

  const vao = gl.createVertexArray();
  const instanceVbo = gl.createBuffer();
  let instanceVboCapacityBytes = 8192 * INSTANCE_BYTES;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, instanceVbo);
  gl.bufferData(gl.ARRAY_BUFFER, instanceVboCapacityBytes, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_INT, INSTANCE_BYTES, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribIPointer(1, 4, gl.UNSIGNED_INT, INSTANCE_BYTES, 16);
  gl.vertexAttribDivisor(1, 1);
  gl.bindVertexArray(null);

  const atlasTexture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    ATLAS_SIZE,
    ATLAS_SIZE,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null,
  );

  // Panel surfaces use lightweight ImageBitmapRenderingContext (0 WebGL contexts per panel!)
  const surfaces = new Map<
    string,
    {
      canvas: OffscreenCanvas;
      ctx: ImageBitmapRenderingContext;
      width: number;
      height: number;
      pendingWidth: number;
      pendingHeight: number;
    }
  >();

  return {
    kind: "webgl2",
    deviceCount: 1,

    registerSurface(terminalId, canvas, width, height) {
      const w = Math.max(1, Math.round(width));
      const h = Math.max(1, Math.round(height));
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("bitmaprenderer");
      if (!ctx) throw new Error(`Could not acquire bitmaprenderer context for ${terminalId}`);
      surfaces.set(terminalId, {
        canvas,
        ctx,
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
      surfaces.delete(terminalId);
    },

    syncAtlas(atlas) {
      if (lost) return;
      const { full, rects } = atlas.consumeUploads();
      if (!full && rects.length === 0) return;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
      // Direct GPU-to-GPU upload from OffscreenCanvas avoids any synchronous CPU readback
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, atlas.canvas);
    },

    renderTerminal(terminalId, bgRgba, cellWidthPx, cellHeightPx, dpr, instances, instanceCount) {
      if (lost) return;
      const s = surfaces.get(terminalId);
      if (!s) return;
      // Apply deferred resize right before transferring the new frame so the canvas never flashes blank
      if (s.width !== s.pendingWidth || s.height !== s.pendingHeight) {
        s.width = s.pendingWidth;
        s.height = s.pendingHeight;
        s.canvas.width = s.width;
        s.canvas.height = s.height;
      }
      if (s.width === 0 || s.height === 0) return;

      if (sharedCanvas.width !== s.width || sharedCanvas.height !== s.height) {
        sharedCanvas.width = s.width;
        sharedCanvas.height = s.height;
      }

      gl.viewport(0, 0, s.width, s.height);
      const r = (bgRgba & 0xff) / 255;
      const g = ((bgRgba >>> 8) & 0xff) / 255;
      const b = ((bgRgba >>> 16) & 0xff) / 255;
      gl.clearColor(r, g, b, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);

      if (instanceCount > 0) {
        gl.useProgram(program);
        gl.uniform2f(uCanvasSize, s.width, s.height);
        gl.uniform2f(uCellSize, cellWidthPx, cellHeightPx);
        gl.uniform1i(uAtlasTex, 0);
        gl.uniform1f(uAtlasSize, ATLAS_SIZE);
        gl.uniform1f(uDpr, dpr);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
        gl.bindVertexArray(vao);
        const view = instances.subarray(0, instanceCount * (INSTANCE_BYTES / 4));
        const neededBytes = view.byteLength;
        gl.bindBuffer(gl.ARRAY_BUFFER, instanceVbo);
        if (neededBytes > instanceVboCapacityBytes) {
          instanceVboCapacityBytes = Math.max(neededBytes, instanceVboCapacityBytes * 2);
          gl.bufferData(gl.ARRAY_BUFFER, instanceVboCapacityBytes, gl.DYNAMIC_DRAW);
        }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, view);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, instanceCount);
        gl.bindVertexArray(null);
      }

      const bitmap = sharedCanvas.transferToImageBitmap();
      s.ctx.transferFromImageBitmap(bitmap);
    },

    simulateDeviceLoss() {
      const ext = gl.getExtension("WEBGL_lose_context");
      ext?.loseContext();
    },

    dispose() {
      lost = true;
      surfaces.clear();
      try {
        gl.deleteTexture(atlasTexture);
        gl.deleteBuffer(instanceVbo);
        gl.deleteVertexArray(vao);
        gl.deleteProgram(program);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {
        // ignore
      }
    },
  };
}
