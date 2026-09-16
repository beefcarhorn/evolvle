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

export type DailyStagePayload = PuzzlePayload & {
  stageIndex: number;
  stageLabel: string;
};

export type DailyChallengePayload = {
  date: string;
  challengeId: string;
  stages: DailyStagePayload[];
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
  recentSolveTimes: Array<{
    puzzleDate: string;
    solveSeconds: number;
    challengeTotalSeconds?: number;
    stageSolveSeconds?: Array<number | null> | null;
  }>;
};
