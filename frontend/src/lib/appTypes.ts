export type SandboxTool = "block" | "draft" | "shaded" | "erase" | "arrow";
export type StageOutcome = number | "gave_up" | null;

export type SandboxSnapshot = {
  blocks: number[];
  draftBlocks: number[];
  shaded: number[];
  arrows: number[][];
};

export type Toast = {
  kind: "error" | "success";
  message: string;
};

export type LocalDailyProgress = {
  challengeId: string;
  startedAtMs: number | null;
  finishedElapsedSeconds?: number | null;
  stageStartedAtMs?: Array<number | null>;
  stageSolveSeconds: StageOutcome[];
  stageSolutions: Array<number[] | null>;
};

export type LocalDailyHistoryEntry = {
  date: string;
  challengeId: string;
  stageSolveSeconds: Array<number | null>;
  totalSolveSeconds: number;
};
