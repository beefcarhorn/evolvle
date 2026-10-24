import { BLOCK_STYLES, type BlockCells, type BlockStyleKey } from "./blockRender";
import { MOTION, type SpringParams } from "./blockMotion";

/**
 * Block motion as a cell complex: every cell owns one face (its block), the
 * bridge to its right and below, and the vertex at its bottom-right corner.
 * Each element has a spring-driven amount whose target follows the board; the
 * shader in blockGL.ts turns those amounts into geometry. Because only targets
 * change when the board changes, any animation can be interrupted mid-flight.
 *
 * Packed layout, TEXELS_PER_CELL RGBA texels per cell, row-major:
 *   0: face scale, opacity, bridge right, bridge down
 *   1: side bulge up, right, down, left (px at full size)
 *   2: border rgb, vertex closure
 *   3: fill rgb, glow alpha
 *   4: glow rgb, glow sigma (px)
 */
export const TEXELS_PER_CELL = 5;

const SIDES = 4;
const UP = 0;
const RIGHT = 1;
const DOWN = 2;
const LEFT = 3;

// border rgb, fill rgb, glow rgb, glow alpha, glow sigma
const COLOR_STRIDE = 11;

const POS_EPS = 5e-4;
const VEL_EPS = 5e-3;
const COLOR_EPS = 1 / 1024;

type RGBA = [number, number, number, number];

function parseColor(css: string): RGBA {
  const text = css.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((ch) => ch + ch).join("") : hex[1];
    const value = parseInt(digits, 16);
    return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, 1];
  }
  const fn = /^rgba?\(([^)]*)\)$/i.exec(text);
  if (fn) {
    const parts = fn[1].split(/[\s,/]+/).filter(Boolean);
    const channel = (part: string) => (part.endsWith("%") ? parseFloat(part) * 2.55 : parseFloat(part)) / 255;
    const alpha = parts[3] === undefined ? 1 : parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    return [channel(parts[0]), channel(parts[1]), channel(parts[2]), alpha];
  }
  throw new Error(`Unsupported block colour: ${css}`);
}

const STYLE_COLORS = new Map<BlockStyleKey, Float32Array>(
  (Object.keys(BLOCK_STYLES) as BlockStyleKey[]).map((key) => {
    const style = BLOCK_STYLES[key];
    const border = parseColor(style.border);
    const fill = parseColor(style.fill);
    const glow = style.glow ? parseColor(style.glow.color) : ([0, 0, 0, 0] as RGBA);
    const sigma = style.glow ? style.glow.blur / 2 : 3;
    return [key, new Float32Array([...border.slice(0, 3), ...fill.slice(0, 3), ...glow, sigma])];
  }),
);

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Semi-implicit Euler; stable for omega * h well below 2. */
function spring(x: Float32Array, v: Float32Array, i: number, target: number, p: SpringParams, h: number) {
  const accel = -p.omega * p.omega * (x[i] - target) - 2 * p.zeta * p.omega * v[i];
  v[i] += accel * h;
  x[i] += v[i] * h;
}

function springSettled(x: Float32Array, v: Float32Array, target: (i: number) => number): boolean {
  for (let i = 0; i < x.length; i += 1) {
    if (Math.abs(x[i] - target(i)) > POS_EPS || Math.abs(v[i]) > VEL_EPS) {
      return false;
    }
  }
  return true;
}

export class BlockSim {
  rows = 0;
  cols = 0;
  /** Latest target cells, exactly as last passed to setCells. */
  cells: BlockCells = [];

  private face = new Float32Array(0);
  private faceV = new Float32Array(0);
  private faceTarget = new Uint8Array(0);
  private bulge = new Float32Array(0);
  private bulgeV = new Float32Array(0);
  private right = new Float32Array(0);
  private rightV = new Float32Array(0);
  private rightTarget = new Uint8Array(0);
  private down = new Float32Array(0);
  private downV = new Float32Array(0);
  private downTarget = new Uint8Array(0);
  private vertex = new Float32Array(0);
  private vertexV = new Float32Array(0);
  private vertexTarget = new Uint8Array(0);
  private color = new Float32Array(0);
  private colorTarget = new Float32Array(0);
  private styled = new Uint8Array(0);
  private packed = new Float32Array(0);
  private carry = 0;
  private active = false;

  get moving(): boolean {
    return this.active;
  }

  setCells(rows: number, cols: number, cells: BlockCells, animate: boolean) {
    const resized = rows !== this.rows || cols !== this.cols;
    if (resized) {
      this.allocate(rows, cols);
    }
    this.cells = cells;

    for (let i = 0; i < rows * cols; i += 1) {
      const key = cells[i] ?? null;
      this.faceTarget[i] = key ? 1 : 0;
      if (!key) {
        // Keep the last colours so a vanishing block fades out in its own style.
        continue;
      }
      const colors = STYLE_COLORS.get(key);
      if (!colors) {
        continue;
      }
      this.colorTarget.set(colors, i * COLOR_STRIDE);
      if (!this.styled[i] || this.face[i] < 0.05) {
        this.color.set(colors, i * COLOR_STRIDE);
      }
      this.styled[i] = 1;
    }

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const i = r * cols + c;
        const here = this.faceTarget[i] === 1;
        const hasRight = c < cols - 1 && this.faceTarget[i + 1] === 1;
        const hasDown = r < rows - 1 && this.faceTarget[i + cols] === 1;
        const hasDiagonal = hasRight && hasDown && this.faceTarget[i + cols + 1] === 1;
        this.rightTarget[i] = here && hasRight ? 1 : 0;
        this.downTarget[i] = here && hasDown ? 1 : 0;
        this.vertexTarget[i] = here && hasDiagonal ? 1 : 0;
      }
    }

    this.active = true;
    if (!animate || (resized && !MOTION.animateInitial)) {
      this.snap();
    }
  }

  /** Advances by dt seconds; returns whether anything is still moving. */
  step(dt: number): boolean {
    if (!this.active) {
      return false;
    }
    const h = 1 / MOTION.stepHz;
    this.carry += Math.min(Math.max(dt, 0), MOTION.maxFrameDt);
    while (this.carry >= h) {
      this.substep(h);
      this.carry -= h;
    }
    if (this.isSettled()) {
      this.snap();
    }
    return this.active;
  }

  /** Jumps every element to its target. */
  snap() {
    const n = this.rows * this.cols;
    for (let i = 0; i < n; i += 1) {
      this.face[i] = this.faceTarget[i];
      this.right[i] = this.rightTarget[i];
      this.down[i] = this.downTarget[i];
      this.vertex[i] = this.vertexTarget[i];
    }
    this.faceV.fill(0);
    this.rightV.fill(0);
    this.downV.fill(0);
    this.vertexV.fill(0);
    this.bulge.fill(0);
    this.bulgeV.fill(0);
    this.color.set(this.colorTarget);
    this.carry = 0;
    this.active = false;
  }

  /** Current state in the texel layout documented at the top of this file. */
  pack(): Float32Array {
    const out = this.packed;
    const n = this.rows * this.cols;
    const fadeEnd = MOTION.face.fadeEnd;
    for (let i = 0; i < n; i += 1) {
      const o = i * TEXELS_PER_CELL * 4;
      const col = i * COLOR_STRIDE;
      const b = i * SIDES;
      const scale = this.face[i];
      out[o] = scale;
      out[o + 1] = smoothstep(0, fadeEnd, scale);
      out[o + 2] = this.right[i];
      out[o + 3] = this.down[i];
      out[o + 4] = this.bulge[b + UP];
      out[o + 5] = this.bulge[b + RIGHT];
      out[o + 6] = this.bulge[b + DOWN];
      out[o + 7] = this.bulge[b + LEFT];
      out[o + 8] = this.color[col];
      out[o + 9] = this.color[col + 1];
      out[o + 10] = this.color[col + 2];
      out[o + 11] = this.vertex[i];
      out[o + 12] = this.color[col + 3];
      out[o + 13] = this.color[col + 4];
      out[o + 14] = this.color[col + 5];
      out[o + 15] = this.color[col + 9];
      out[o + 16] = this.color[col + 6];
      out[o + 17] = this.color[col + 7];
      out[o + 18] = this.color[col + 8];
      out[o + 19] = this.color[col + 10];
    }
    return out;
  }

  private allocate(rows: number, cols: number) {
    const n = rows * cols;
    this.rows = rows;
    this.cols = cols;
    this.face = new Float32Array(n);
    this.faceV = new Float32Array(n);
    this.faceTarget = new Uint8Array(n);
    this.bulge = new Float32Array(n * SIDES);
    this.bulgeV = new Float32Array(n * SIDES);
    this.right = new Float32Array(n);
    this.rightV = new Float32Array(n);
    this.rightTarget = new Uint8Array(n);
    this.down = new Float32Array(n);
    this.downV = new Float32Array(n);
    this.downTarget = new Uint8Array(n);
    this.vertex = new Float32Array(n);
    this.vertexV = new Float32Array(n);
    this.vertexTarget = new Uint8Array(n);
    this.color = new Float32Array(n * COLOR_STRIDE);
    this.colorTarget = new Float32Array(n * COLOR_STRIDE);
    this.styled = new Uint8Array(n);
    this.packed = new Float32Array(n * TEXELS_PER_CELL * 4);
    this.carry = 0;
  }

  private substep(h: number) {
    const { rows, cols } = this;
    const colorK = 1 - Math.exp(-h / MOTION.colorTau);
    const limit = MOTION.bulge.limit;

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const i = r * cols + c;

        const faceTarget = this.faceTarget[i];
        spring(this.face, this.faceV, i, faceTarget, faceTarget ? MOTION.face.grow : MOTION.face.shrink, h);

        for (let s = i * SIDES; s < (i + 1) * SIDES; s += 1) {
          spring(this.bulge, this.bulgeV, s, 0, MOTION.bulge.spring, h);
          if (Math.abs(this.bulge[s]) > limit) {
            this.bulge[s] = Math.sign(this.bulge[s]) * limit;
            this.bulgeV[s] = 0;
          }
        }

        if (c < cols - 1) {
          this.stepBridge(this.right, this.rightV, this.rightTarget, i, i + 1, true, h);
        }
        if (r < rows - 1) {
          this.stepBridge(this.down, this.downV, this.downTarget, i, i + cols, false, h);
        }

        const vertexTarget = this.vertexTarget[i];
        spring(this.vertex, this.vertexV, i, vertexTarget, vertexTarget ? MOTION.vertex.close : MOTION.vertex.open, h);

        for (let k = i * COLOR_STRIDE; k < (i + 1) * COLOR_STRIDE; k += 1) {
          this.color[k] += (this.colorTarget[k] - this.color[k]) * colorK;
        }
      }
    }
  }

  private stepBridge(
    x: Float32Array,
    v: Float32Array,
    target: Uint8Array,
    a: number,
    b: number,
    horizontal: boolean,
    h: number,
  ) {
    const fused = target[a] === 1;
    const before = x[a];
    spring(x, v, a, target[a], fused ? MOTION.bridge.fuse : MOTION.bridge.split, h);
    const neck = MOTION.bridge.neck;
    if (fused && before < neck && x[a] >= neck) {
      this.onConnect(v, a, b, horizontal);
    } else if (!fused && before >= neck && x[a] < neck) {
      this.onTear(a, b, horizontal);
    }
  }

  /** The tongues just touched: snap the neck shut and set the flanks wobbling. */
  private onConnect(v: Float32Array, a: number, b: number, horizontal: boolean) {
    v[a] += MOTION.bridge.connectSnap;
    const impulse = MOTION.bulge.wobble * MOTION.bulge.spring.omega;
    const flanks = horizontal ? [UP, DOWN] : [LEFT, RIGHT];
    for (const cell of [a, b]) {
      for (const side of flanks) {
        this.bulgeV[cell * SIDES + side] += impulse;
      }
    }
  }

  /** The neck just tore: the sides that lost their join recoil inward. */
  private onTear(a: number, b: number, horizontal: boolean) {
    const impulse = MOTION.bulge.dent * MOTION.bulge.spring.omega;
    this.bulgeV[a * SIDES + (horizontal ? RIGHT : DOWN)] -= impulse;
    this.bulgeV[b * SIDES + (horizontal ? LEFT : UP)] -= impulse;
  }

  private isSettled(): boolean {
    const zero = () => 0;
    if (
      !springSettled(this.face, this.faceV, (i) => this.faceTarget[i]) ||
      !springSettled(this.right, this.rightV, (i) => this.rightTarget[i]) ||
      !springSettled(this.down, this.downV, (i) => this.downTarget[i]) ||
      !springSettled(this.vertex, this.vertexV, (i) => this.vertexTarget[i]) ||
      !springSettled(this.bulge, this.bulgeV, zero)
    ) {
      return false;
    }
    for (let k = 0; k < this.color.length; k += 1) {
      if (Math.abs(this.color[k] - this.colorTarget[k]) > COLOR_EPS) {
        return false;
      }
    }
    return true;
  }
}
