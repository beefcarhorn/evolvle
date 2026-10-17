import type { PuzzlePayload, ValidationIssue } from "./types";
import type { NavTab } from "./view";
import type { StageOutcome } from "./appTypes";

const DAILY_NUMBERING_START_DATE = "2026-10-17";

const ISSUE_MESSAGE_BY_CODE: Record<string, string> = {
  missing_given_square: "Some required clue squares are missing.",
  filled_given_shaded: "Some shaded clue cells must remain empty.",
  block_without_arrow: "A block must touch an arrow anchor.",
  block_multiple_anchors: "A block cannot touch multiple arrow anchors.",
  arrow_too_few_blocks: "At least one arrow has fewer than two blocks.",
  shape_not_plus_one: "A block does not match previous-shape-plus-one growth.",
  count_mismatch: "Your filled cell count is incorrect.",
};

export function todayLocalIso(): string {
  const value = new Date();
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function puzzleNumberForDate(dateIso: string): number | null {
  const [yearRaw, monthRaw, dayRaw] = dateIso.split("-");
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const day = Number(dayRaw);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return null;
  }

  const [startYearRaw, startMonthRaw, startDayRaw] = DAILY_NUMBERING_START_DATE.split("-");
  const startYear = Number(startYearRaw);
  const startMonth = Number(startMonthRaw);
  const startDay = Number(startDayRaw);
  if (!Number.isFinite(startYear) || !Number.isFinite(startMonth) || !Number.isFinite(startDay)) {
    return null;
  }

  const targetUtc = Date.UTC(year, month - 1, day);
  const startUtc = Date.UTC(startYear, startMonth - 1, startDay);
  const dayDiff = Math.floor((targetUtc - startUtc) / (24 * 60 * 60 * 1000));
  if (dayDiff < 0) {
    return null;
  }
  return dayDiff + 1;
}

export function tabFromPath(pathname: string): NavTab | null {
  const first = pathname.toLowerCase().split("/").filter(Boolean)[0] ?? "";
  if (!first) {
    return null;
  }
  if (first === "create" || first === "load") {
    return first;
  }
  if (first === "daily") {
    return "daily";
  }
  return "daily";
}

export function initialFilled(puzzle: PuzzlePayload | null): Set<number> {
  return new Set(puzzle?.givenSquares ?? []);
}

export function simplifyIssues(issues: ValidationIssue[]): ValidationIssue[] {
  if (!issues.length) {
    return [];
  }
  const first = issues[0];
  return [
    {
      code: first.code,
      cells: first.cells,
      message: ISSUE_MESSAGE_BY_CODE[first.code] ?? first.message,
    },
  ];
}

export function isStageSolved(outcome: StageOutcome): outcome is number {
  return typeof outcome === "number";
}

export function isStageFinished(outcome: StageOutcome): boolean {
  return outcome !== null;
}

export function setsEqual(a: Set<number>, b: Set<number>): boolean {
  if (a === b) {
    return true;
  }
  if (a.size !== b.size) {
    return false;
  }
  for (const value of a) {
    if (!b.has(value)) {
      return false;
    }
  }
  return true;
}

export function arrowPathsEqual(a: number[][], b: number[][]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].length !== b[i].length) {
      return false;
    }
    for (let j = 0; j < a[i].length; j += 1) {
      if (a[i][j] !== b[i][j]) {
        return false;
      }
    }
  }
  return true;
}

export function parseGridDimensionStrict(value: string): number | null {
  if (!/^\d+$/.test(value)) {
    return null;
  }
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 4 || parsed > 2048) {
    return null;
  }
  return parsed;
}
