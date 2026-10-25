import type { PuzzlePayload, ValidationIssue } from "./types";
import type { NavTab } from "./view";
import type { StageOutcome } from "./appTypes";

const DAILY_NUMBERING_START_DATE = "2026-10-17";
const EASTERN_TIME_ZONE = "America/New_York";

const ISSUE_MESSAGE_BY_CODE: Record<string, string> = {
  missing_given_square: "Gray tiles can't be removed.",
  filled_given_shaded: "Shapes can't cover removed tiles.",
  block_without_arrow: "Every shape needs exactly one tile on an arrow. This shape has none.",
  block_multiple_anchors: "Every shape needs exactly one tile on an arrow. This shape has more than one.",
  arrow_too_few_blocks: "Every arrow needs at least two shapes attached to it.",
  shape_not_plus_one: "Along an arrow, each shape must be an exact copy of the one before it (not rotated or flipped), plus one extra tile.",
  count_mismatch: "Your shapes follow every rule, but this isn't the puzzle's solution.",
};

function easternDateParts(value: Date): { year: string; month: string; day: string } {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: EASTERN_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(value);
  const year = parts.find((part) => part.type === "year")?.value ?? "0000";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return { year, month, day };
}

function parseOffsetMinutes(offsetValue: string): number | null {
  if (offsetValue === "GMT" || offsetValue === "UTC") {
    return 0;
  }
  const match = offsetValue.match(/^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) {
    return null;
  }
  const sign = match[1] === "+" ? 1 : -1;
  const hours = Number(match[2]);
  const minutes = Number(match[3] ?? "0");
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    return null;
  }
  return sign * (hours * 60 + minutes);
}

function offsetMinutesAt(value: Date): number | null {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: EASTERN_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "shortOffset",
  });
  const offsetLabel = formatter.formatToParts(value).find((part) => part.type === "timeZoneName")?.value ?? "";
  return parseOffsetMinutes(offsetLabel);
}

export function todayEasternIso(nowMs: number = Date.now()): string {
  const { year, month, day } = easternDateParts(new Date(nowMs));
  return `${year}-${month}-${day}`;
}

export function formatIsoDateInEastern(dateIso: string, month: "short" | "long" = "long"): string {
  const [yearRaw, monthRaw, dayRaw] = dateIso.split("-");
  const year = Number(yearRaw);
  const monthIndex = Number(monthRaw);
  const day = Number(dayRaw);
  if (!Number.isFinite(year) || !Number.isFinite(monthIndex) || !Number.isFinite(day)) {
    return dateIso;
  }
  const stableReference = new Date(Date.UTC(year, monthIndex - 1, day, 12, 0, 0));
  return new Intl.DateTimeFormat("en-US", {
    timeZone: EASTERN_TIME_ZONE,
    month,
    day: "numeric",
    year: "numeric",
  }).format(stableReference);
}

export function secondsUntilNextEasternMidnight(nowMs: number = Date.now()): number {
  const { year, month, day } = easternDateParts(new Date(nowMs));
  const nextUtcDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) + 1));
  const nextYear = nextUtcDate.getUTCFullYear();
  const nextMonth = nextUtcDate.getUTCMonth() + 1;
  const nextDay = nextUtcDate.getUTCDate();
  const midnightGuess = new Date(Date.UTC(nextYear, nextMonth - 1, nextDay, 0, 0, 0));
  const offsetMinutes = offsetMinutesAt(midnightGuess);
  if (offsetMinutes === null) {
    return 0;
  }
  const nextMidnightUtcMs = Date.UTC(nextYear, nextMonth - 1, nextDay, 0, 0, 0) - offsetMinutes * 60_000;
  return Math.max(0, Math.floor((nextMidnightUtcMs - nowMs) / 1000));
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
      arrows: first.arrows,
      message: ISSUE_MESSAGE_BY_CODE[first.code] ?? first.message,
    },
  ];
}

export function collectIssueArrows(issues: ValidationIssue[]): Set<number> {
  return new Set(issues.flatMap((issue) => issue.arrows ?? []));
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

/** Shaded cells joined to the board edge through a 4-connected chain of shaded cells. */
export function edgeConnectedShaded(rows: number, cols: number, shaded: Set<number>): Set<number> {
  const open = new Set<number>();
  const stack: number[] = [];
  for (const idx of shaded) {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    if (r === 0 || c === 0 || r === rows - 1 || c === cols - 1) {
      open.add(idx);
      stack.push(idx);
    }
  }
  while (stack.length > 0) {
    const idx = stack.pop()!;
    const c = idx % cols;
    const neighbours = [idx - cols, idx + cols, c > 0 ? idx - 1 : -1, c < cols - 1 ? idx + 1 : -1];
    for (const next of neighbours) {
      if (next >= 0 && next < rows * cols && shaded.has(next) && !open.has(next)) {
        open.add(next);
        stack.push(next);
      }
    }
  }
  return open;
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
