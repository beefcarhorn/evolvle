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
