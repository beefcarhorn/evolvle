export type RulesBoardSpec = {
  rows: number;
  cols: number;
  givenSquares: Set<number>;
  givenShaded: Set<number>;
  arrowPaths: number[][];
};

/**
 * The 5x5 example board shown on the How to Play pages.
 * Decoded from share code:
 * pz1_eNodyjEOgCAQBdG7bD0FHwGVq5AtiIW9lsa7u7GZ5CXz2GW9Ysff0_rYkNDi2B1KFHIil_AMj0pDzlBBO4p7Rc39_QB6aBEO
 */
export const RULES_BOARD: RulesBoardSpec = {
  rows: 5,
  cols: 5,
  givenSquares: new Set([8, 11, 13]),
  givenShaded: new Set([0, 4, 20, 24]),
  arrowPaths: [
    [5, 6, 1],
    [14, 19, 18, 17, 16],
  ],
};

/**
 * The 12x5 board on the "I'm confused" page: one arrow straight down the middle column.
 * Its shapes are drawn as blue tiles (CONFUSED_SCRIPT), so it has no gray tiles.
 * Decoded from share code (whose gray tiles became those blue tiles):
 * pz1_eNodjDEOwzAMxP6imUMlWVbqrxQeggzdmzHI36MauIUHkJf8ZKghh4xAvjI-hip16YYZ5nit44lvtE4oYYQTfSJnGS8aEcS7eC-uRK5CrkKJ9teb0XK5Oef9ADL3Gf4
 */
export const CONFUSED_BOARD: RulesBoardSpec = {
  rows: 12,
  cols: 5,
  givenSquares: new Set(),
  givenShaded: new Set([0, 4, 55, 59]),
  arrowPaths: [[2, 7, 12, 17, 22, 27, 32, 37, 42, 47, 52, 57]],
};

/*
 * Practice boards for the How to Play pages, all 5x5 (index = row * 5 + col):
 *    0  1  2  3  4
 *    5  6  7  8  9
 *   10 11 12 13 14
 *   15 16 17 18 19
 *   20 21 22 23 24
 * Any answer that passes the page's rules counts; the solutions below are one example each.
 */

/**
 * Rule 1 practice: all three gray tiles start off the arrow. Linking them
 * straight up to 7 and 8 joins two arrow tiles into one shape, so they have to
 * spread out. One solution adds 5, 7, 9, 10, 14, 15, 19.
 */
export const RULE_1_PRACTICE_BOARD: RulesBoardSpec = {
  rows: 5,
  cols: 5,
  givenSquares: new Set([2, 16, 18]),
  givenShaded: new Set(),
  arrowPaths: [[5, 6, 7, 8, 9]],
};

/**
 * Rule 2 practice: fixing the gray tiles for rule 1 leaves an arrow with too
 * few shapes, so extra shapes have to go on non-adjacent arrow tiles.
 * One solution adds 1, 3, 11, 21, 23.
 */
export const RULE_2_PRACTICE_BOARD: RulesBoardSpec = {
  rows: 5,
  cols: 5,
  givenSquares: new Set([4, 12]),
  givenShaded: new Set(),
  arrowPaths: [
    [1, 6, 11, 16, 21],
    [3, 8, 13, 18, 23],
  ],
};

/**
 * Final practice, every rule. Unique solution: add 8, 10, 12, 14, giving
 * 10,15 → 12,17,18 → 3,8,9,14 along the arrow (a domino, then an L, then the L plus one).
 */
export const FINAL_PRACTICE_BOARD: RulesBoardSpec = {
  rows: 5,
  cols: 5,
  givenSquares: new Set([3, 9, 15, 17, 18]),
  givenShaded: new Set([0, 4, 20, 22, 24]),
  arrowPaths: [[10, 11, 12, 13, 14]],
};
