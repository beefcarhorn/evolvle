/**
 * Scripted frames for the example board on the How to Play pages.
 *
 * Highlights are hardcoded per frame rather than computed by the validator:
 * each page only teaches the rules introduced so far, so a frame can be
 * "correct" for that page while still failing the full ruleset.
 *
 * Cell indices on the 5x5 rules board (see rulesBoard.ts):
 *    0  1  2  3  4
 *    5  6  7  8  9
 *   10 11 12 13 14
 *   15 16 17 18 19
 *   20 21 22 23 24
 * Gray tiles: 8, 11, 13. Shaded corners: 0, 4, 20, 24.
 * Arrows: 5 → 6 → 1 and 14 → 19 → 18 → 17 → 16.
 */

export type RulesFrame = {
  /** Blue (player) tiles. Gray tiles are always present and not listed here. */
  filled: Set<number>;
  /** Tiles drawn red; may include both blue and gray tiles. */
  highlighted: Set<number>;
  /** Arrows drawn red, as indices into the board's arrowPaths (0 = top-left, 1 = bottom). */
  highlightedArrows: Set<number>;
  /** A copy of some blue tiles sliding (and maybe rotating) across the board. */
  ghost?: RulesGhost;
  /** The ghost has arrived; it rests at its destination and fades out. */
  ghostLanded?: boolean;
  /** Extra text under the page text; it fades in on the first frame that has it and then stays. */
  caption?: string;
  holdMs: number;
};

export type RulesGhost = {
  /** Tiles copied, at their starting positions. */
  cells: number[];
  /** Offset in cells from the starting bounding box to the destination one. */
  dx: number;
  dy: number;
  /** Degrees, about the centre of the copied tiles' bounding box. */
  rotate?: number;
  moveMs: number;
};

export type RulesScript = RulesFrame[];

function frame(
  filled: number[],
  holdMs: number,
  {
    cells = [],
    arrows = [],
    ghost,
    ghostLanded,
    caption,
  }: { cells?: number[]; arrows?: number[]; ghost?: RulesGhost; ghostLanded?: boolean; caption?: string } = {},
): RulesFrame {
  return {
    filled: new Set(filled),
    highlighted: new Set(cells),
    highlightedArrows: new Set(arrows),
    ghost,
    ghostLanded,
    caption,
    holdMs,
  };
}

export const STATIC_EMPTY_SCRIPT: RulesScript = [frame([], 0)];

/** The 12 non-corner edge cells, clockwise from the bottom right. */
const RING = [23, 22, 21, 15, 10, 5, 1, 2, 3, 9, 14, 19];

/** Page 2: doodle the ring in one tile at a time, then erase it in the same order. */
export const DOODLE_RING_SCRIPT: RulesScript = [
  ...RING.map((_, i) => frame(RING.slice(0, i), 1000)),
  ...RING.map((_, i) => frame(RING.slice(i), 1000)),
];

const TOP_RIGHT_SHAPE = [1, 2, 3, 8, 9, 13, 14, 19];
const BOTTOM_SHAPE = [21, 22, 23];
const without = (cells: number[], ...removed: number[]) => cells.filter((cell) => !removed.includes(cell));

/**
 * Page 3: start from the full ring, where the bottom shape touches no arrow
 * and the top-right shape touches three arrow tiles. Fix the bottom by adding
 * 17, fix the top right by removing 19 then 14, then undo it all.
 */
export const ONE_ARROW_TILE_SCRIPT: RulesScript = [
  frame(RING, 3000, { cells: [...TOP_RIGHT_SHAPE, ...BOTTOM_SHAPE] }),
  frame([...RING, 17], 1000, { cells: TOP_RIGHT_SHAPE }),
  frame([...without(RING, 19), 17], 1000, { cells: without(TOP_RIGHT_SHAPE, 19) }),
  frame([...without(RING, 19, 14), 17], 3000),
  frame([...without(RING, 19), 17], 1000, { cells: without(TOP_RIGHT_SHAPE, 19) }),
  frame([...RING, 17], 1000, { cells: TOP_RIGHT_SHAPE }),
];

/** Where page 3 ends up: every shape has exactly one arrow tile. */
const ONE_ARROW_TILE_SOLVED = [...without(RING, 19, 14), 17];

/** Where page 4 ends up: every arrow has at least two shapes. */
const TWO_SHAPES_PER_ARROW_SOLVED = [...without(ONE_ARROW_TILE_SOLVED, 2), 14];

/**
 * Page 4: page 3's solution leaves the bottom arrow with a single shape.
 * Removing 2 splits the top shape, leaving 3/8/9/13 off any arrow for a beat;
 * adding 14 hooks that piece onto the bottom arrow as its second shape.
 */
export const TWO_SHAPES_PER_ARROW_SCRIPT: RulesScript = [
  frame(ONE_ARROW_TILE_SOLVED, 3000, { arrows: [1] }),
  frame(without(ONE_ARROW_TILE_SOLVED, 2), 1000, { cells: [3, 8, 9, 13], arrows: [1] }),
  frame(TWO_SHAPES_PER_ARROW_SOLVED, 3000),
  frame(without(ONE_ARROW_TILE_SOLVED, 2), 1000, { cells: [3, 8, 9, 13], arrows: [1] }),
];

/**
 * Page 6: every rule now applies, so highlights follow the full ruleset.
 * Each step toggles one tile; `cells`/`arrows` are the highlights after it.
 * Ends solved: arrow 1 grows 5 → 1,2 and arrow 2 grows 8,13,14 → 11,16,21,22.
 */
const GROWTH_STEPS: Array<{ toggle: number; cells: number[]; arrows?: number[] }> = [
  { toggle: 15, cells: [1, 3, 5, 8, 9, 10, 11, 13, 14, 17, 21, 22, 23] },
  { toggle: 10, cells: [1, 3, 5, 8, 9, 11, 13, 14, 17, 21, 22, 23] },
  { toggle: 3, cells: [1, 5, 8, 9, 11, 13, 14, 17, 21, 22, 23] },
  { toggle: 2, cells: [8, 9, 11, 13, 14, 17, 21, 22, 23] },
  { toggle: 17, cells: [11, 21, 22, 23], arrows: [1] },
  { toggle: 16, cells: [8, 9, 11, 13, 14, 16, 21, 22, 23] },
  { toggle: 23, cells: [8, 9, 11, 13, 14, 16, 21, 22] },
  { toggle: 9, cells: [] },
];

/** Every shape fails the growth rule at the start. */
const GROWTH_START_HIGHLIGHT = [1, 3, 5, 8, 9, 10, 11, 13, 14, 15, 17, 21, 22, 23];

const toggled = (cells: number[], cell: number) => (cells.includes(cell) ? without(cells, cell) : [...cells, cell]);

const GROWTH_STATES = GROWTH_STEPS.reduce<number[][]>(
  (states, step) => [...states, toggled(states[states.length - 1], step.toggle)],
  [TWO_SHAPES_PER_ARROW_SOLVED],
);

const GROWTH_FRAMES = [
  frame(GROWTH_STATES[0], 3000, { cells: GROWTH_START_HIGHLIGHT }),
  ...GROWTH_STEPS.map((step, i) =>
    frame(GROWTH_STATES[i + 1], i === GROWTH_STEPS.length - 1 ? 3000 : 1000, { cells: step.cells, arrows: step.arrows }),
  ),
];

/** Fix one tile per second, hold, then undo in reverse back to the start. */
export const GROWTH_SCRIPT: RulesScript = [...GROWTH_FRAMES, ...GROWTH_FRAMES.slice(1, -1).reverse()];

/**
 * "I'm confused" page, on CONFUSED_BOARD (12 rows x 5 cols, index = row * 5 + col).
 * Builds shapes of size 1 to 5 down the single arrow. Each step slides a copy
 * of the latest shape to where the next one goes, then adds one tile to it.
 * The last copy has to rotate 180 degrees to fit, so the bottom shape is drawn
 * red: rotations don't count. Then the tiles fade out one at a time, bottom up.
 */
const CONFUSED_SHAPES = [[2], [11, 12], [18, 22, 23], [33, 36, 37, 38], [46, 51, 52, 53, 56]];
const CONFUSED_BOTTOM_SHAPE = CONFUSED_SHAPES[CONFUSED_SHAPES.length - 1];

/** How each shape's copy travels to the next shape, and the tile added after it lands. */
const CONFUSED_STEPS: Array<{ ghost: RulesGhost; added: number }> = [
  { ghost: { cells: CONFUSED_SHAPES[0], dx: 0, dy: 2, moveMs: 900 }, added: 11 },
  { ghost: { cells: CONFUSED_SHAPES[1], dx: 1, dy: 2, moveMs: 1000 }, added: 18 },
  { ghost: { cells: CONFUSED_SHAPES[2], dx: 0, dy: 3, moveMs: 1000 }, added: 36 },
  { ghost: { cells: CONFUSED_SHAPES[3], dx: 0, dy: 4, rotate: 180, moveMs: 1600 }, added: 46 },
];

/** Where a ghost's tiles end up: rotated within their bounding box, then offset. */
function ghostDestination({ cells, dx, dy, rotate = 0 }: RulesGhost, cols: number): number[] {
  const rows = cells.map((cell) => Math.floor(cell / cols));
  const columns = cells.map((cell) => cell % cols);
  const [top, bottom] = [Math.min(...rows), Math.max(...rows)];
  const [left, right] = [Math.min(...columns), Math.max(...columns)];
  const flipped = ((rotate % 360) + 360) % 360 === 180;
  return cells.map((_, i) => {
    const r = flipped ? top + bottom - rows[i] : rows[i];
    const c = flipped ? left + right - columns[i] : columns[i];
    return (r + dy) * cols + c + dx;
  });
}

const CONFUSED_COLS = 5;
const LANDED_HOLD_MS = 500;
const GROWN_HOLD_MS = 900;
const FADE_STEP_MS = 147;

const CONFUSED_CAPTION =
  "The top four shapes follow the rule. The bottom shape only fits if the copy is rotated, and rotating isn't allowed, so it's wrong.";

function buildConfusedScript(): RulesScript {
  const frames: RulesFrame[] = [frame([], 800), frame(CONFUSED_SHAPES[0], GROWN_HOLD_MS)];
  let filled = [...CONFUSED_SHAPES[0]];
  CONFUSED_STEPS.forEach(({ ghost, added }, i) => {
    const last = i === CONFUSED_STEPS.length - 1;
    // The ghost rests briefly where it lands before the next frame swaps in real tiles.
    frames.push(frame(filled, ghost.moveMs + 150, { ghost }));
    const landed = ghostDestination(ghost, CONFUSED_COLS);
    filled = [...filled, ...landed];
    frames.push(frame(filled, LANDED_HOLD_MS, { ghost, ghostLanded: true, cells: last ? landed : [] }));
    filled = [...filled, added];
    frames.push(
      last
        ? frame(filled, 7000, { cells: CONFUSED_BOTTOM_SHAPE, caption: CONFUSED_CAPTION })
        : frame(filled, GROWN_HOLD_MS),
    );
  });
  // Remove one tile at a time, bottom up, so the shapes vanish largest to smallest.
  // Removing the last tile loops back to the empty first frame.
  const removalOrder = [...filled].sort((a, b) => b - a);
  removalOrder.slice(0, -1).forEach((_, i) => {
    const remaining = removalOrder.slice(i + 1);
    frames.push(
      frame(remaining, FADE_STEP_MS, { cells: CONFUSED_BOTTOM_SHAPE.filter((cell) => remaining.includes(cell)) }),
    );
  });
  return frames;
}

export const CONFUSED_SCRIPT: RulesScript = buildConfusedScript();
