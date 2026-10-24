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
  /** Indices into arrowPaths to draw as invalid. */
  arrows?: number[];
};

export type CheckResponse = {
  correct: boolean;
  expectedCount: number;
  submittedCount: number;
  issues: ValidationIssue[];
};

export type PuzzleSolutionPayload = {
  puzzleId: string;
  filledCells: number[];
};
