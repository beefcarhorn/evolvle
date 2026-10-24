/**
 * Every tunable that shapes how blocks move. Springs live in blockSim.ts and
 * drive per-element amounts; the `shape` block is compiled into the shader in
 * blockGL.ts and decides what those amounts look like.
 */

/** Damped spring: angular frequency in rad/s and damping ratio (1 = critical). */
export type SpringParams = { omega: number; zeta: number };

export const MOTION = {
  /** Springs are integrated at a fixed rate, independent of display refresh. */
  stepHz: 240,
  /** Longest frame gap simulated in one go (tab switches, long tasks). */
  maxFrameDt: 1 / 20,
  /** Animate the board contents on first mount instead of appearing settled. */
  animateInitial: false,

  /** A single cell's block: grows from its centre, shrinks back into it. */
  face: {
    grow: { omega: 26, zeta: 0.6 } as SpringParams,
    shrink: { omega: 30, zeta: 1 } as SpringParams,
    /** Opacity reaches 1 at this scale, so tiny blocks fade rather than pop. */
    fadeEnd: 0.55,
  },

  /** The connection between two adjacent cells (0 = apart, 1 = fused). */
  bridge: {
    fuse: { omega: 21, zeta: 0.42 } as SpringParams,
    split: { omega: 26, zeta: 1 } as SpringParams,
    /** Bridge amount at which the two tongues first touch / finally tear. */
    neck: 0.4,
    /** Extra fuse velocity when the neck forms: the elastic snap together. */
    connectSnap: 2.2,
  },

  /** Closing of the hole in the middle of a 2x2 (0 = open, 1 = filled). */
  vertex: {
    close: { omega: 18, zeta: 0.85 } as SpringParams,
    open: { omega: 32, zeta: 1 } as SpringParams,
  },

  /** Per-side surface wobble of a block, in px at full block size. */
  bulge: {
    spring: { omega: 30, zeta: 0.22 } as SpringParams,
    /** Approximate inward recoil of a side whose neighbour just tore away. */
    dent: 3.5,
    /** Approximate outward wobble of the sides beside a freshly fused join. */
    wobble: 1.1,
    /** Sides never move further than this, so a block cannot fold over itself. */
    limit: 6,
  },

  /**
   * Cosmetic swell of the outline around the primary pointer while it is
   * pressed on a block. Independent of the board springs; it never changes
   * which cells are fused.
   */
  press: {
    /** false removes the effect entirely, including its shader code. */
    enabled: true,
    /** Outward push in px right at the pointer. Below INSET it stays inside its own cell. */
    amount: 2.5,
    /** Distance in px from the pointer at which the push has faded to zero. */
    radius: 22,
    /** Underdamped so a fresh press lands with a slight give. */
    press: { omega: 30, zeta: 0.5 } as SpringParams,
    release: { omega: 24, zeta: 1 } as SpringParams,
  },

  /** Time constant (s) for colour changes such as hover previews and errors. */
  colorTau: 0.07,

  /** Geometry of in-between states, all in board px unless noted. */
  shape: {
    /** Tongue root radius at the start of a fuse, as a fraction of block size. */
    tongueRoot: 0.55,
    /** Tongue tip radius at the start of a fuse, as a fraction of block size. */
    tongueTip: 0.25,
    /** Smooth-union width between the two tongues; fades to 0 when fused. */
    neckBlend: 12,
    /** Smooth-union width added per unit of fuse overshoot: the jelly swell. */
    swellBlend: 28,
    /** Largest fillet between a thin bridge and the block it grows out of. */
    meniscus: 6,
    /** Half-size of the region around a grid vertex its fillets may touch. */
    vertexClip: 12,
  },
} as const;
