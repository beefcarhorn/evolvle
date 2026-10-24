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
  holdMs: number;
};

export type RulesScript = RulesFrame[];

function frame(
  filled: number[],
  holdMs: number,
  { cells = [], arrows = [] }: { cells?: number[]; arrows?: number[] } = {},
): RulesFrame {
  return { filled: new Set(filled), highlighted: new Set(cells), highlightedArrows: new Set(arrows), holdMs };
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
 * Static: shapes of size 1 to 5 down the single arrow. Each grows correctly from
 * the one above, except the bottom shape, which is a mirror image and drawn red.
 */
const CONFUSED_BOTTOM_SHAPE = [46, 51, 52, 53, 56];
const CONFUSED_BLUE_TILES = [2, 11, 12, 18, 22, 23, 33, 36, 37, 38, ...CONFUSED_BOTTOM_SHAPE];

export const CONFUSED_SCRIPT: RulesScript = [frame(CONFUSED_BLUE_TILES, 0, { cells: CONFUSED_BOTTOM_SHAPE })];
