export type PuzzlePayload = {
  puzzleId: string;
  source: "daily" | "custom";
  date: string | null;
  seed: number;
  rows: number;
  cols: number;
  givenSquares: number[];
  givenShaded: number[];
  arrowPaths: number[][];
};

export type ValidationIssue = {
  code: string;
  message: string;
  cells: number[];
};

export type CheckResponse = {
  correct: boolean;
  expectedCount: number;
  submittedCount: number;
  issues: ValidationIssue[];
};

export type Stats = {
  gamesPlayed: number;
  gamesWon: number;
  currentStreak: number;
  maxStreak: number;
  winRate: number;
  avgSolveSeconds: number | null;
  lastPlayedDate: string | null;
};

export type MeResponse = {
  user: { id: number; email: string };
  stats: Stats;
};

export type Friend = {
  id: number;
  email: string;
};

export type DailyLeaderboardRow = {
  userId: number;
  email: string;
  solveSeconds: number;
  isYou: boolean;
};

export type DailyProgress = {
  date: string;
  puzzleId: string;
  started: boolean;
  startedAt: string | null;
  serverNow: string;
  solved: boolean;
  bestSolveSeconds: number | null;
  solutionCells: number[] | null;
};
