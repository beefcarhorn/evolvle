import type { BlockCells, BlockStyleKey } from "./blockRender";

/**
 * Plans and plays the ambient boards behind the landing page. Each episode
 * draws an arrow, places a few gray clue tiles, fills in the rest of the
 * solution in blue from tail to head, holds, then takes it all apart in
 * reverse and erases the arrow from head to tail. Shapes follow the game's
 * rules locally: each covers exactly one arrow tile, no two shapes touch, and
 * every shape is the previous one (translated only, never rotated or
 * reflected) plus one tile. Purely cosmetic; nothing here is checked by the
 * validator or the generator.
 */

export type BackgroundArrow = {
  id: number;
  /** Cell indices from tail to head. */
  path: number[];
  leaving: boolean;
};

type Tile = { cell: number; style: BlockStyleKey; addAt: number; removeAt: number };

type Episode = {
  id: number;
  start: number;
  arrow: number[];
  tiles: Tile[];
  arrowOutAt: number;
  endAt: number;
  /** Cells reserved for this episode (its cells plus a one-cell halo). */
  reserved: number[];
  leaving: boolean;
};

type Plan = { arrow: number[]; shapes: number[][] };

export const TIMING = {
  arrowDraw: 900,
  tileAdd: 240,
  shapeGap: 420,
  hold: 2800,
  tileRemove: 130,
  /** Pause after the arrow is drawn, then after the clues are placed. */
  cluePause: 250,
  clueAdd: 160,
  fillPause: 450,
  arrowLinger: 350,
  arrowErase: 900,
  /** Random delay between episode starts. */
  spawnMin: 700,
  spawnMax: 2400,
};

const ARROW_MIN = 6;
const ARROW_MAX = 10;
const PLAN_ATTEMPTS = 24;
const GROW_ATTEMPTS = 10;
const CELLS_PER_EPISODE = 110;
const MAX_EPISODES = 8;
const CLUES_MIN = 2;
const CLUES_MAX = 3;

const DIRS: Array<[number, number]> = [
  [-1, 0],
  [0, 1],
  [1, 0],
  [0, -1],
];

type Rng = () => number;

/** Inclusive cell bounds that episodes must stay out of. */
export type KeepOut = { r0: number; c0: number; r1: number; c1: number };

const randInt = (rng: Rng, lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));

function shuffle<T>(items: T[], rng: Rng): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export class BackgroundDirector {
  cells: BlockCells;
  arrows: BackgroundArrow[] = [];

  private now = 0;
  private nextSpawn = 0;
  private nextId = 1;
  private episodes: Episode[] = [];
  /** Reference counts, since halos of neighbouring episodes may overlap. */
  private reserved: Uint16Array;
  private keepOut: KeepOut | null = null;
  private visibleSignature = "";

  constructor(
    readonly rows: number,
    readonly cols: number,
    private readonly rng: Rng = Math.random,
  ) {
    this.cells = new Array<BlockStyleKey | null>(rows * cols).fill(null);
    this.reserved = new Uint16Array(rows * cols);
  }

  /** Region new episodes avoid, such as the landing title; existing ones are left alone. */
  setKeepOut(keepOut: KeepOut | null) {
    this.keepOut = keepOut;
  }

  private get targetEpisodes(): number {
    return Math.max(1, Math.min(MAX_EPISODES, Math.round((this.rows * this.cols) / CELLS_PER_EPISODE)));
  }

  /** Advances by dt ms; reports which outputs changed. */
  advance(dt: number): { cells: boolean; arrows: boolean } {
    this.now += dt;
    let arrowsChanged = false;

    for (const ep of this.episodes) {
      if (!ep.leaving && this.now >= ep.arrowOutAt) {
        ep.leaving = true;
        arrowsChanged = true;
      }
    }
    const finished = this.episodes.filter((ep) => this.now >= ep.endAt);
    if (finished.length > 0) {
      for (const ep of finished) {
        for (const cell of ep.reserved) this.reserved[cell] -= 1;
      }
      this.episodes = this.episodes.filter((ep) => this.now < ep.endAt);
      arrowsChanged = true;
    }

    if (this.now >= this.nextSpawn && this.episodes.length < this.targetEpisodes) {
      const plan = this.plan();
      if (plan) {
        this.episodes.push(this.schedule(plan));
        arrowsChanged = true;
        this.nextSpawn = this.now + TIMING.spawnMin + this.rng() * (TIMING.spawnMax - TIMING.spawnMin);
      } else {
        this.nextSpawn = this.now + 1000;
      }
    }

    if (arrowsChanged) {
      this.arrows = this.episodes.map((ep) => ({ id: ep.id, path: ep.arrow, leaving: ep.leaving }));
    }
    return { cells: this.updateCells(), arrows: arrowsChanged };
  }

  private updateCells(): boolean {
    const visible: Tile[] = [];
    for (const ep of this.episodes) {
      const t = this.now - ep.start;
      for (const tile of ep.tiles) {
        if (t >= tile.addAt && t < tile.removeAt) visible.push(tile);
      }
    }
    const signature = visible.map((tile) => tile.cell).join(",");
    if (signature === this.visibleSignature) {
      return false;
    }
    this.visibleSignature = signature;
    const next = new Array<BlockStyleKey | null>(this.rows * this.cols).fill(null);
    for (const tile of visible) next[tile.cell] = tile.style;
    this.cells = next;
    return true;
  }

  private schedule(plan: Plan): Episode {
    const clues = this.pickClues(plan.shapes);
    const tiles: Tile[] = [];
    let t = TIMING.arrowDraw + TIMING.cluePause;
    for (const cell of shuffle([...clues], this.rng)) {
      tiles.push({ cell, style: "given", addAt: t, removeAt: 0 });
      t += TIMING.clueAdd;
    }
    t += TIMING.fillPause;
    // Shapes are already ordered tail to head along the arrow.
    for (const shape of plan.shapes) {
      for (const cell of shape) {
        if (clues.has(cell)) continue;
        tiles.push({ cell, style: "player", addAt: t, removeAt: 0 });
        t += TIMING.tileAdd;
      }
      t += TIMING.shapeGap;
    }
    t += TIMING.hold;
    for (let i = tiles.length - 1; i >= 0; i -= 1) {
      tiles[i].removeAt = t;
      t += TIMING.tileRemove;
    }
    const arrowOut = t + TIMING.arrowLinger;

    const cells = new Set<number>([...plan.arrow, ...plan.shapes.flat()]);
    const reserved = new Set<number>();
    for (const cell of cells) {
      const r = Math.floor(cell / this.cols);
      const c = cell % this.cols;
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (this.inBounds(r + dr, c + dc)) reserved.add((r + dr) * this.cols + c + dc);
        }
      }
    }
    for (const cell of reserved) this.reserved[cell] += 1;

    return {
      id: this.nextId++,
      start: this.now,
      arrow: plan.arrow,
      tiles,
      arrowOutAt: this.now + arrowOut,
      endAt: this.now + arrowOut + TIMING.arrowErase,
      reserved: [...reserved],
      leaving: false,
    };
  }

  /** One random tile from each of a few random shapes. */
  private pickClues(shapes: number[][]): Set<number> {
    const count = Math.min(shapes.length, randInt(this.rng, CLUES_MIN, CLUES_MAX));
    const chosen = shuffle([...shapes], this.rng).slice(0, count);
    return new Set(chosen.map((shape) => shape[Math.floor(this.rng() * shape.length)]));
  }

  private inBounds(r: number, c: number): boolean {
    return r >= 0 && c >= 0 && r < this.rows && c < this.cols;
  }

  private free(r: number, c: number): boolean {
    const k = this.keepOut;
    if (k && r >= k.r0 && r <= k.r1 && c >= k.c0 && c <= k.c1) {
      return false;
    }
    return this.inBounds(r, c) && this.reserved[r * this.cols + c] === 0;
  }

  private plan(): Plan | null {
    for (let attempt = 0; attempt < PLAN_ATTEMPTS; attempt += 1) {
      const arrow = this.walkArrow();
      if (!arrow) continue;
      const shapes = this.placeShapes(arrow);
      if (shapes) return { arrow, shapes };
    }
    return null;
  }

  /** Random walk that never touches itself, preferring to keep going straight. */
  private walkArrow(): number[] | null {
    const r0 = randInt(this.rng, 0, this.rows - 1);
    const c0 = randInt(this.rng, 0, this.cols - 1);
    if (!this.free(r0, c0)) return null;
    const length = randInt(this.rng, ARROW_MIN, ARROW_MAX);
    const path: Array<[number, number]> = [[r0, c0]];
    const used = new Set<number>([r0 * this.cols + c0]);
    let dir = randInt(this.rng, 0, 3);

    while (path.length < length) {
      const [r, c] = path[path.length - 1];
      const options = [dir, (dir + 1) % 4, (dir + 3) % 4].filter((d) => {
        const nr = r + DIRS[d][0];
        const nc = c + DIRS[d][1];
        if (!this.free(nr, nc) || used.has(nr * this.cols + nc)) return false;
        // The new cell may only touch the cell it extends from.
        return DIRS.every(([dr, dc]) => {
          const ar = nr + dr;
          const ac = nc + dc;
          return (ar === r && ac === c) || !used.has(ar * this.cols + ac);
        });
      });
      if (options.length === 0) break;
      dir = options.includes(dir) && this.rng() < 0.65 ? dir : options[Math.floor(this.rng() * options.length)];
      const next: [number, number] = [r + DIRS[dir][0], c + DIRS[dir][1]];
      path.push(next);
      used.add(next[0] * this.cols + next[1]);
    }
    return path.length >= ARROW_MIN ? path.map(([r, c]) => r * this.cols + c) : null;
  }

  /**
   * Places 3 or 4 shapes along the arrow, each one tile bigger than the last,
   * at increasing arrow positions. Returns each shape's cells in build order.
   */
  private placeShapes(arrow: number[]): number[][] | null {
    const count = arrow.length >= 8 ? randInt(this.rng, 3, 4) : 3;
    const arrowIndex = new Map(arrow.map((cell, i) => [cell, i]));
    const taken = new Set<number>();
    const shapes: number[][] = [];
    let relative: Array<[number, number]> = this.rng() < 0.5 ? [[0, 0]] : [[0, 0], this.rng() < 0.5 ? [0, 1] : [1, 0]];
    let prevAnchor = -1;

    for (let k = 0; k < count; k += 1) {
      const target = Math.round(((k + 0.5) * arrow.length) / count);
      let placed: { cells: number[]; anchor: number; shape: Array<[number, number]> } | null = null;

      for (let attempt = 0; attempt < GROW_ATTEMPTS && !placed; attempt += 1) {
        const shape = k === 0 ? relative : this.grow(relative);
        if (!shape) break;
        placed = this.bestPlacement(shape, arrow, arrowIndex, taken, prevAnchor, target);
      }
      if (!placed) return null;

      for (const cell of placed.cells) {
        taken.add(cell);
      }
      shapes.push(this.buildOrder(placed.cells, arrow[placed.anchor]));
      relative = placed.shape;
      prevAnchor = placed.anchor;
    }
    return shapes;
  }

  /** The shape plus one random orthogonal neighbour. */
  private grow(shape: Array<[number, number]>): Array<[number, number]> | null {
    const have = new Set(shape.map(([r, c]) => `${r},${c}`));
    const options: Array<[number, number]> = [];
    for (const [r, c] of shape) {
      for (const [dr, dc] of DIRS) {
        const key = `${r + dr},${c + dc}`;
        if (!have.has(key)) {
          have.add(key);
          options.push([r + dr, c + dc]);
        }
      }
    }
    return options.length > 0 ? [...shape, options[Math.floor(this.rng() * options.length)]] : null;
  }

  private bestPlacement(
    shape: Array<[number, number]>,
    arrow: number[],
    arrowIndex: Map<number, number>,
    taken: Set<number>,
    prevAnchor: number,
    target: number,
  ): { cells: number[]; anchor: number; shape: Array<[number, number]> } | null {
    let best: { cells: number[]; anchor: number; shape: Array<[number, number]> } | null = null;
    let bestScore = Infinity;

    for (let j = prevAnchor + 1; j < arrow.length; j += 1) {
      const ar = Math.floor(arrow[j] / this.cols);
      const ac = arrow[j] % this.cols;
      for (const [sr, sc] of shape) {
        const cells: number[] = [];
        let ok = true;
        for (const [r, c] of shape) {
          const pr = r - sr + ar;
          const pc = c - sc + ac;
          const cell = pr * this.cols + pc;
          // In bounds and unreserved; covers no arrow tile except this anchor.
          if (!this.free(pr, pc) || (cell !== arrow[j] && arrowIndex.has(cell))) {
            ok = false;
            break;
          }
          // Separate from earlier shapes on this arrow.
          if (taken.has(cell) || DIRS.some(([dr, dc]) => this.inBounds(pr + dr, pc + dc) && taken.has((pr + dr) * this.cols + pc + dc))) {
            ok = false;
            break;
          }
          cells.push(cell);
        }
        if (!ok) continue;
        const score = Math.abs(j - target) + this.rng() * 0.9;
        if (score < bestScore) {
          bestScore = score;
          best = { cells, anchor: j, shape };
        }
      }
    }
    return best;
  }

  /** Breadth-first from the arrow tile, so a shape stays connected while it grows. */
  private buildOrder(cells: number[], anchor: number): number[] {
    const remaining = new Set(cells);
    const order = [anchor];
    remaining.delete(anchor);
    for (let i = 0; i < order.length; i += 1) {
      const r = Math.floor(order[i] / this.cols);
      const c = order[i] % this.cols;
      for (const [dr, dc] of shuffle([...DIRS], this.rng)) {
        const cell = (r + dr) * this.cols + c + dc;
        if (this.inBounds(r + dr, c + dc) && remaining.has(cell)) {
          remaining.delete(cell);
          order.push(cell);
        }
      }
    }
    return order;
  }
}
