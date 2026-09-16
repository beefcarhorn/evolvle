import { useEffect, useMemo, useRef, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import AppNav from "./components/AppNav";
import {
  checkPuzzle,
  createManualPuzzle,
  fetchPuzzleByCode,
  fetchTodayPuzzle,
} from "./lib/api";
import type { DailyChallengePayload, PuzzlePayload, Stats, ValidationIssue } from "./lib/types";
import { TAB_PATHS, type NavTab } from "./lib/view";
import CreatePage from "./pages/CreatePage";
import DailyPage from "./pages/DailyPage";
import HomePage from "./pages/HomePage";
import LoadPage from "./pages/LoadPage";

function todayLocalIso(): string {
  const value = new Date();
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const today = todayLocalIso();
type SandboxTool = "block" | "shaded" | "erase" | "arrow";

type SandboxSnapshot = {
  blocks: number[];
  shaded: number[];
  arrows: number[][];
};

type Toast = {
  kind: "error" | "success";
  message: string;
};

type HoveredGraphPoint = {
  x: number;
  y: number;
  puzzleDate: string;
  solveSeconds: number;
  challengeTotalSeconds?: number;
  stageSolveSeconds?: Array<number | null> | null;
};

type LocalDailyProgress = {
  challengeId: string;
  startedAtMs: number | null;
  stageSolveSeconds: Array<number | null>;
  stageSolutions: Array<number[] | null>;
};

type LocalDailyHistoryEntry = {
  date: string;
  challengeId: string;
  stageSolveSeconds: Array<number | null>;
  totalSolveSeconds: number;
};

const ISSUE_MESSAGE_BY_CODE: Record<string, string> = {
  missing_given_square: "Some required clue squares are missing.",
  filled_given_shaded: "Some shaded clue cells must remain empty.",
  block_without_arrow: "A block must touch an arrow anchor.",
  block_multiple_anchors: "A block cannot touch multiple arrow anchors.",
  arrow_too_few_blocks: "At least one arrow has fewer than two blocks.",
  shape_not_plus_one: "A block does not match previous-shape-plus-one growth.",
  count_mismatch: "Your filled cell count is incorrect.",
};

function tabFromPath(pathname: string): NavTab | null {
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

function initialFilled(puzzle: PuzzlePayload | null): Set<number> {
  return new Set(puzzle?.givenSquares ?? []);
}

function normalizeSnapshot(snapshot: SandboxSnapshot): SandboxSnapshot {
  return {
    blocks: [...snapshot.blocks].sort((a, b) => a - b),
    shaded: [...snapshot.shaded].sort((a, b) => a - b),
    arrows: snapshot.arrows.map((path) => [...path]),
  };
}

function snapshotsEqual(a: SandboxSnapshot, b: SandboxSnapshot): boolean {
  return JSON.stringify(normalizeSnapshot(a)) === JSON.stringify(normalizeSnapshot(b));
}

function simplifyIssues(issues: ValidationIssue[]): ValidationIssue[] {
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

function formatSeconds(total: number): string {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatChartDateLabel(value: string): string {
  return value.slice(5);
}

function formatLongDate(value: string): string {
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function setsEqual(a: Set<number>, b: Set<number>): boolean {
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

function arrowPathsEqual(a: number[][], b: number[][]): boolean {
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

function parseGridDimension(value: string, fallback = 8): number {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return Math.max(4, fallback);
  }
  return Math.max(4, parsed);
}

function normalizeRecentSolveTimes(values: Stats["recentSolveTimes"] | undefined): Array<{
  puzzleDate: string;
  solveSeconds: number;
  challengeTotalSeconds?: number;
  stageSolveSeconds?: Array<number | null> | null;
}> {
  if (!values?.length) {
    return [];
  }
  const bestByDate = new Map<string, {
    solveSeconds: number;
    challengeTotalSeconds?: number;
    stageSolveSeconds?: Array<number | null> | null;
  }>();
  for (const row of values) {
    const previous = bestByDate.get(row.puzzleDate);
    if (previous === undefined || row.solveSeconds < previous.solveSeconds) {
      bestByDate.set(row.puzzleDate, {
        solveSeconds: row.solveSeconds,
        challengeTotalSeconds: row.challengeTotalSeconds,
        stageSolveSeconds: row.stageSolveSeconds,
      });
    }
  }
  return Array.from(bestByDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-20)
    .map(([puzzleDate, value]) => ({
      puzzleDate,
      solveSeconds: value.solveSeconds,
      challengeTotalSeconds: value.challengeTotalSeconds,
      stageSolveSeconds: value.stageSolveSeconds,
    }));
}

function buildSolveGraph(recentSolveTimes: Array<{
  puzzleDate: string;
  solveSeconds: number;
  challengeTotalSeconds?: number;
  stageSolveSeconds?: Array<number | null> | null;
}>) {
  if (!recentSolveTimes.length) {
    return null;
  } 

  const width = 640;
  const height = 260;
  const paddingLeft = 50;
  const paddingRight = 14;
  const paddingTop = 14;
  const paddingBottom = 42;
  const plotWidth = width - paddingLeft - paddingRight;
  const plotHeight = height - paddingTop - paddingBottom;

  const maxSeconds = Math.max(...recentSolveTimes.map((row) => row.solveSeconds));
  const yMax = Math.max(60, Math.ceil((maxSeconds * 1.1) / 10) * 10);
  const yTickCount = 4;
  const yTicks = Array.from({ length: yTickCount + 1 }, (_, index) => {
    const value = Math.round((yMax * (yTickCount - index)) / yTickCount);
    const y = paddingTop + (plotHeight * index) / yTickCount;
    return { value, y };
  });

  const points = recentSolveTimes.map((row, index) => {
    const x = recentSolveTimes.length === 1
      ? paddingLeft + plotWidth / 2
      : paddingLeft + (plotWidth * index) / (recentSolveTimes.length - 1);
    const y = paddingTop + plotHeight - (row.solveSeconds / yMax) * plotHeight;
    return {
      ...row,
      x,
      y,
    };
  });

  const linePath = points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`)
    .join(" ");

  const labelEvery = Math.max(1, Math.ceil(points.length / 6));

  return {
    width,
    height,
    paddingLeft,
    paddingTop,
    plotWidth,
    plotHeight,
    yTicks,
    points,
    linePath,
    labelEvery,
  };
}

const STATS_STORAGE_KEY = "evolvle_local_stats_v1";
const DAILY_PROGRESS_PREFIX = "evolvle_daily_progress_v1_";
const DAILY_HISTORY_KEY = "evolvle_daily_history_v1";
const RULES_SEEN_KEY = "evolvle_rules_seen_v1";

function dailyProgressKey(date: string): string {
  return `${DAILY_PROGRESS_PREFIX}${date}`;
}

function readJson<T>(key: string): T | null {
  const raw = localStorage.getItem(key);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}

function deriveStatsFromHistory(entries: LocalDailyHistoryEntry[]): Stats {
  const uniqueByDate = new Map<string, LocalDailyHistoryEntry>();
  for (const entry of entries) {
    uniqueByDate.set(entry.date, entry);
  }
  const solved = Array.from(uniqueByDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  const gamesPlayed = solved.length;
  const gamesWon = solved.length;
  const winRate = gamesPlayed ? 100 : 0;
  const avgSolveSeconds = gamesWon
    ? Math.round(solved.reduce((sum, row) => sum + row.totalSolveSeconds, 0) / gamesWon)
    : null;
  const lastPlayedDate = solved.length ? solved[solved.length - 1].date : null;

  let currentStreak = 0;
  let maxStreak = 0;
  let previousMs: number | null = null;
  for (const entry of solved) {
    const currentMs = Date.parse(`${entry.date}T00:00:00`);
    if (!Number.isFinite(currentMs)) {
      continue;
    }
    if (previousMs !== null && currentMs - previousMs === 24 * 60 * 60 * 1000) {
      currentStreak += 1;
    } else {
      currentStreak = 1;
    }
    if (currentStreak > maxStreak) {
      maxStreak = currentStreak;
    }
    previousMs = currentMs;
  }

  const recentSolveTimes = solved.slice(-20).map((entry) => ({
    puzzleDate: entry.date,
    solveSeconds: entry.totalSolveSeconds,
    challengeTotalSeconds: entry.totalSolveSeconds,
    stageSolveSeconds: entry.stageSolveSeconds,
  }));

  return {
    gamesPlayed,
    gamesWon,
    currentStreak,
    maxStreak,
    winRate,
    avgSolveSeconds,
    lastPlayedDate,
    recentSolveTimes,
  };
}

function loadLocalStats(): Stats {
  const stored = readJson<Stats>(STATS_STORAGE_KEY);
  if (stored) {
    return stored;
  }
  return deriveStatsFromHistory(readJson<LocalDailyHistoryEntry[]>(DAILY_HISTORY_KEY) ?? []);
}

function saveLocalStats(stats: Stats): void {
  writeJson(STATS_STORAGE_KEY, stats);
}

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [busyMessage, setBusyMessage] = useState("Preparing daily challenge...");
  const [toast, setToast] = useState<Toast | null>(null);
  const [toastQueue, setToastQueue] = useState<Toast[]>([]);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [statsModalOpen, setStatsModalOpen] = useState(false);

  const [dailyChallenge, setDailyChallenge] = useState<DailyChallengePayload | null>(null);
  const [dailyFilledByStage, setDailyFilledByStage] = useState<Set<number>[]>([]);
  const [dailyResultByStage, setDailyResultByStage] = useState<string[]>([]);
  const [dailyIssuesByStage, setDailyIssuesByStage] = useState<ValidationIssue[][]>([]);
  const [dailyStageSolveSeconds, setDailyStageSolveSeconds] = useState<Array<number | null>>([]);
  const [dailyActiveStageIndex, setDailyActiveStageIndex] = useState(0);
  const [dailyChallengeStartedAtMs, setDailyChallengeStartedAtMs] = useState<number | null>(null);
  const [dailyActiveStageStartedAtMs, setDailyActiveStageStartedAtMs] = useState<number | null>(null);
  const [dailyStageElapsedBaseSeconds, setDailyStageElapsedBaseSeconds] = useState<number[]>([]);
  const [dailyTransitionDirection, setDailyTransitionDirection] = useState<"left" | "right" | null>(null);
  const [dailySolvedSeconds, setDailySolvedSeconds] = useState<number | null>(null);
  const [dailyChallengeStarted, setDailyChallengeStarted] = useState(false);
  const [dailyClockTick, setDailyClockTick] = useState(0);
  const [dailyStatusLoading, setDailyStatusLoading] = useState(false);
  const [winModalOpen, setWinModalOpen] = useState(false);
  const [lastSolveSeconds, setLastSolveSeconds] = useState<number | null>(null);

  const [loadPuzzle, setLoadPuzzle] = useState<PuzzlePayload | null>(null);
  const [loadFilled, setLoadFilled] = useState<Set<number>>(new Set());
  const [loadResult, setLoadResult] = useState<string>("");
  const [loadIssues, setLoadIssues] = useState<ValidationIssue[]>([]);

  const [shareCode, setShareCode] = useState("");
  const [latestCreateCode, setLatestCreateCode] = useState("");

  const [stats, setStats] = useState<Stats>(() => loadLocalStats());
  const [shareResultBusy, setShareResultBusy] = useState(false);

  const [hoveredPoint, setHoveredPoint] = useState<HoveredGraphPoint | null>(null);

  const [sandboxRows, setSandboxRows] = useState("8");
  const [sandboxCols, setSandboxCols] = useState("8");
  const [sandboxTool, setSandboxTool] = useState<SandboxTool>("block");
  const [sandboxBlocks, setSandboxBlocks] = useState<Set<number>>(new Set());
  const [sandboxShaded, setSandboxShaded] = useState<Set<number>>(new Set());
  const [sandboxArrows, setSandboxArrows] = useState<number[][]>([]);

  const [sandboxHistory, setSandboxHistory] = useState<SandboxSnapshot[]>([{ blocks: [], shaded: [], arrows: [] }]);
  const [sandboxHistoryIndex, setSandboxHistoryIndex] = useState(0);
  const sandboxHistoryIndexRef = useRef(0);

  const sandboxRef = useRef<{ blocks: Set<number>; shaded: Set<number>; arrows: number[][] }>({
    blocks: new Set(),
    shaded: new Set(),
    arrows: [],
  });

  useEffect(() => {
    sandboxRef.current = {
      blocks: sandboxBlocks,
      shaded: sandboxShaded,
      arrows: sandboxArrows,
    };
  }, [sandboxBlocks, sandboxShaded, sandboxArrows]);

  useEffect(() => {
    sandboxHistoryIndexRef.current = sandboxHistoryIndex;
  }, [sandboxHistoryIndex]);

  const activeTab = tabFromPath(location.pathname);
  const dailyPuzzle = dailyChallenge?.stages[dailyActiveStageIndex] ?? null;
  const dailyFilled = dailyFilledByStage[dailyActiveStageIndex] ?? new Set<number>();
  const dailyResult = dailyResultByStage[dailyActiveStageIndex] ?? "";
  const dailyIssues = dailyIssuesByStage[dailyActiveStageIndex] ?? [];
  const dailyHasStarted = dailyChallengeStarted;
  const dailyIsSolved = dailySolvedSeconds !== null;
  const canSandboxUndo = sandboxHistoryIndex > 0;
  const canSandboxRedo = sandboxHistoryIndex < sandboxHistory.length - 1;
  const activeDailyDate = dailyChallenge?.date ?? today;
  const recentSolveTimes = useMemo(() => normalizeRecentSolveTimes(stats.recentSolveTimes), [stats.recentSolveTimes]);
  const solveGraph = useMemo(() => buildSolveGraph(recentSolveTimes), [recentSolveTimes]);

  const nowForDaily = Date.now() + dailyClockTick * 0;
  const activeStageRunningSeconds =
    dailyHasStarted && !dailyIsSolved && dailyActiveStageStartedAtMs !== null
      ? Math.max(0, Math.floor((nowForDaily - dailyActiveStageStartedAtMs) / 1000))
      : 0;
  const totalElapsedSeconds =
    dailyHasStarted && !dailyIsSolved && dailyChallengeStartedAtMs !== null
      ? Math.max(0, Math.floor((nowForDaily - dailyChallengeStartedAtMs) / 1000))
      : dailyStageElapsedBaseSeconds.reduce((sum, value) => sum + value, 0) + activeStageRunningSeconds;

  function showError(message: string) {
    setToastQueue((prev) => [...prev, { kind: "error", message }]);
  }

  function showSuccess(message: string) {
    setToastQueue((prev) => [...prev, { kind: "success", message }]);
  }

  useEffect(() => {
    if (toast || !toastQueue.length) {
      return;
    }
    setToast(toastQueue[0]);
    setToastQueue((prev) => prev.slice(1));
  }, [toast, toastQueue]);

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!statsModalOpen) {
      setHoveredPoint(null);
    }
  }, [statsModalOpen]);

  useEffect(() => {
    if (location.pathname !== "/daily" || !dailyChallenge?.stages.length) {
      return;
    }
    if (localStorage.getItem(RULES_SEEN_KEY) === "1") {
      return;
    }
    setRulesModalOpen(true);
  }, [location.pathname, dailyChallenge?.challengeId]);

  useEffect(() => {
    void loadDaily();
  }, []);

  useEffect(() => {
    if (!dailyChallenge?.stages.length) {
      return;
    }
    void hydrateDailyProgress();
  }, [dailyChallenge?.challengeId]);

  useEffect(() => {
    if (!dailyHasStarted || dailyIsSolved || dailyActiveStageStartedAtMs === null) {
      return;
    }
    const timer = setInterval(() => {
      setDailyClockTick((value) => value + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [dailyActiveStageStartedAtMs, dailyHasStarted, dailyIsSolved]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (location.pathname !== "/create") {
        return;
      }

      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }

      const key = event.key.toLowerCase();
      const ctrlOrMeta = event.ctrlKey || event.metaKey;

      if (!ctrlOrMeta) {
        if (key === "b") {
          event.preventDefault();
          setSandboxTool("block");
          return;
        }
        if (key === "s") {
          event.preventDefault();
          setSandboxTool("shaded");
          return;
        }
        if (key === "a") {
          event.preventDefault();
          setSandboxTool("arrow");
          return;
        }
        if (key === "e") {
          event.preventDefault();
          setSandboxTool("erase");
          return;
        }
      }

      if (!ctrlOrMeta) {
        return;
      }

      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        applySandboxUndo();
        return;
      }
      if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        applySandboxRedo();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [location.pathname, sandboxHistoryIndex, sandboxHistory]);

  useEffect(() => {
    const rows = parseGridDimension(sandboxRows || "8");
    const cols = parseGridDimension(sandboxCols || "8");
    const maxIdx = rows * cols;

    const currentBlocks = sandboxRef.current.blocks;
    const currentShaded = sandboxRef.current.shaded;
    const currentArrows = sandboxRef.current.arrows;

    const nextBlocks = new Set([...currentBlocks].filter((index) => index < maxIdx));
    const nextShaded = new Set([...currentShaded].filter((index) => index < maxIdx));
    const nextArrows = currentArrows.map((path) => path.filter((index) => index < maxIdx)).filter((path) => path.length >= 2);

    const blocksChanged = !setsEqual(currentBlocks, nextBlocks);
    const shadedChanged = !setsEqual(currentShaded, nextShaded);
    const arrowsChanged = !arrowPathsEqual(currentArrows, nextArrows);

    if (!blocksChanged && !shadedChanged && !arrowsChanged) {
      return;
    }

    if (blocksChanged) {
      setSandboxBlocks(nextBlocks);
    }
    if (shadedChanged) {
      setSandboxShaded(nextShaded);
    }
    if (arrowsChanged) {
      setSandboxArrows(nextArrows);
    }
    commitSandboxSnapshot();
  }, [sandboxRows, sandboxCols]);

  function goToTab(tab: NavTab) {
    navigate(TAB_PATHS[tab]);
  }

  function goHome() {
    navigate("/");
  }

  const landingDateLabel = new Intl.DateTimeFormat(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${today}T00:00:00`));

  function resetDaily(next: DailyChallengePayload) {
    const initialFilledByStage = next.stages.map((stage) => initialFilled(stage));
    setDailyChallenge(next);
    setDailyFilledByStage(initialFilledByStage);
    setDailyIssuesByStage(next.stages.map(() => []));
    setDailyResultByStage(next.stages.map(() => ""));
    setDailyStageSolveSeconds(next.stages.map(() => null));
    setDailyStageElapsedBaseSeconds(next.stages.map(() => 0));
    setDailyActiveStageIndex(0);
    setDailyChallengeStartedAtMs(null);
    setDailyActiveStageStartedAtMs(null);
    setDailyChallengeStarted(false);
    setDailyTransitionDirection(null);
    setDailySolvedSeconds(null);
    setDailyStatusLoading(false);
    setWinModalOpen(false);
    setLastSolveSeconds(null);
  }

  function resetLoad(next: PuzzlePayload) {
    setLoadPuzzle(next);
    setLoadFilled(initialFilled(next));
    setLoadIssues([]);
    setLoadResult("");
  }

  function snapshotFromCurrent(): SandboxSnapshot {
    return {
      blocks: Array.from(sandboxRef.current.blocks),
      shaded: Array.from(sandboxRef.current.shaded),
      arrows: sandboxRef.current.arrows.map((path) => [...path]),
    };
  }

  function syncSandboxFromPuzzle(next: PuzzlePayload) {
    const blocks = new Set(next.givenSquares);
    const shaded = new Set(next.givenShaded);
    const arrows = next.arrowPaths.map((path) => [...path]);
    setSandboxRows(String(next.rows));
    setSandboxCols(String(next.cols));
    setSandboxBlocks(blocks);
    setSandboxShaded(shaded);
    setSandboxArrows(arrows);
    const snapshot: SandboxSnapshot = {
      blocks: Array.from(blocks),
      shaded: Array.from(shaded),
      arrows,
    };
    setSandboxHistory([snapshot]);
    setSandboxHistoryIndex(0);
    sandboxHistoryIndexRef.current = 0;
  }

  function commitSandboxSnapshot() {
    requestAnimationFrame(() => {
      const nextSnapshot = snapshotFromCurrent();
      setSandboxHistory((prev) => {
        const trimmed = prev.slice(0, sandboxHistoryIndexRef.current + 1);
        const last = trimmed[trimmed.length - 1];
        if (last && snapshotsEqual(last, nextSnapshot)) {
          return prev;
        }
        const appended = [...trimmed, nextSnapshot];
        sandboxHistoryIndexRef.current = appended.length - 1;
        setSandboxHistoryIndex(appended.length - 1);
        return appended;
      });
    });
  }

  function applySandboxSnapshot(snapshot: SandboxSnapshot, index: number) {
    setSandboxBlocks(new Set(snapshot.blocks));
    setSandboxShaded(new Set(snapshot.shaded));
    setSandboxArrows(snapshot.arrows.map((path) => [...path]));
    sandboxHistoryIndexRef.current = index;
    setSandboxHistoryIndex(index);
  }

  function applySandboxUndo() {
    if (!canSandboxUndo) {
      return;
    }
    const nextIndex = sandboxHistoryIndex - 1;
    applySandboxSnapshot(sandboxHistory[nextIndex], nextIndex);
  }

  function applySandboxRedo() {
    if (!canSandboxRedo) {
      return;
    }
    const nextIndex = sandboxHistoryIndex + 1;
    applySandboxSnapshot(sandboxHistory[nextIndex], nextIndex);
  }

  async function hydrateDailyProgress() {
    if (!dailyChallenge) {
      return;
    }
    setDailyStatusLoading(true);
    try {
      const stageCount = dailyChallenge.stages.length;
      const progress = readJson<LocalDailyProgress>(dailyProgressKey(activeDailyDate));
      const hasMatchingProgress = progress?.challengeId === dailyChallenge.challengeId;
      const stageTimes = (hasMatchingProgress ? progress.stageSolveSeconds : []).slice(0, stageCount);
      while (stageTimes.length < stageCount) {
        stageTimes.push(null);
      }

      setDailyStageSolveSeconds(stageTimes);
      setDailyStageElapsedBaseSeconds(stageTimes.map((value) => value ?? 0));
      setDailyIssuesByStage(dailyChallenge.stages.map(() => []));
      setDailyResultByStage(dailyChallenge.stages.map(() => ""));
      setDailyFilledByStage(
        dailyChallenge.stages.map((stage, index) => {
          const solvedCells = hasMatchingProgress ? progress?.stageSolutions[index] : null;
          if (solvedCells?.length) {
            return new Set(solvedCells);
          }
          return initialFilled(stage);
        })
      );

      const firstUnsolved = stageTimes.findIndex((value) => value === null);
      setDailyActiveStageIndex(firstUnsolved === -1 ? stageCount - 1 : firstUnsolved);

      const correctedStart = hasMatchingProgress ? (progress?.startedAtMs ?? null) : null;
      setDailyChallengeStartedAtMs(correctedStart);

      const solved = stageTimes.every((value) => value !== null);
      if (correctedStart !== null && !solved && firstUnsolved !== -1) {
        setDailyActiveStageStartedAtMs(correctedStart);
        setDailyChallengeStarted(true);
      } else {
        setDailyActiveStageStartedAtMs(null);
        setDailyChallengeStarted(correctedStart !== null || solved);
      }

      setDailySolvedSeconds(solved ? stageTimes.reduce((sum, value) => sum + (value ?? 0), 0) : null);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setDailyStatusLoading(false);
    }
  }

  async function loadDaily() {
    setLoading(true);
    setBusyMessage("Preparing daily challenge...");
    try {
      const next = await fetchTodayPuzzle(today);
      resetDaily(next);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function loadByCode() {
    const code = shareCode.trim();
    if (!code) {
      return;
    }
    setLoading(true);
    setBusyMessage("Loading puzzle by code...");
    try {
      const next = await fetchPuzzleByCode(code);
      resetLoad(next);
      showSuccess(`Loaded puzzle: ${next.puzzleId}`);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function createSandboxPuzzle() {
    const rows = parseGridDimension(sandboxRows || "8");
    const cols = parseGridDimension(sandboxCols || "8");

    setLoading(true);
    setBusyMessage("Saving sandbox puzzle...");
    try {
      const next = await createManualPuzzle({
        rows,
        cols,
        givenSquares: Array.from(sandboxBlocks),
        givenShaded: Array.from(sandboxShaded),
        arrowPaths: sandboxArrows,
      });
      setLatestCreateCode(next.puzzleId);
      showSuccess(`Sandbox puzzle created: ${next.puzzleId}`);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function onStartDailyTimer() {
    if (!dailyChallenge || !dailyPuzzle) {
      return;
    }
    if (dailyStatusLoading || dailyIsSolved || dailyHasStarted) {
      return;
    }

    const now = Date.now();
    setDailyChallengeStarted(true);
    setDailyChallengeStartedAtMs(now);
    setDailyActiveStageStartedAtMs(now);
    writeJson(dailyProgressKey(activeDailyDate), {
      challengeId: dailyChallenge.challengeId,
      startedAtMs: now,
      stageSolveSeconds: dailyStageSolveSeconds,
      stageSolutions: dailyChallenge.stages.map(() => null),
    } satisfies LocalDailyProgress);
  }

  function setActiveDailyFilled(next: Set<number>) {
    setDailyFilledByStage((prev) => {
      const current = prev[dailyActiveStageIndex] ?? new Set<number>();
      if (setsEqual(current, next)) {
        return prev;
      }
      return prev.map((value, index) => (index === dailyActiveStageIndex ? next : value));
    });
    setActiveDailyIssues([]);
    setActiveDailyResult("");
  }

  function setLoadFilledWithFeedbackClear(next: Set<number>) {
    setLoadFilled((prev) => (setsEqual(prev, next) ? prev : next));
    setLoadIssues([]);
    setLoadResult("");
  }

  function setActiveDailyIssues(next: ValidationIssue[]) {
    setDailyIssuesByStage((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? next : value)));
  }

  function setActiveDailyResult(next: string) {
    setDailyResultByStage((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? next : value)));
  }

  function stageSolveSecondsAt(index: number): number {
    const solved = dailyStageSolveSeconds[index];
    if (solved !== null) {
      return solved;
    }
    if (index === dailyActiveStageIndex && dailyActiveStageStartedAtMs !== null) {
      return (dailyStageElapsedBaseSeconds[index] ?? 0) + Math.max(0, Math.floor((Date.now() - dailyActiveStageStartedAtMs) / 1000));
    }
    return dailyStageElapsedBaseSeconds[index] ?? 0;
  }

  function transitionToStage(nextIndex: number, direction: "left" | "right") {
    if (!dailyChallenge || nextIndex < 0 || nextIndex >= dailyChallenge.stages.length || nextIndex === dailyActiveStageIndex) {
      return;
    }

    const now = Date.now();
    if (dailyActiveStageStartedAtMs !== null) {
      const elapsedForCurrent = (dailyStageElapsedBaseSeconds[dailyActiveStageIndex] ?? 0)
        + Math.max(0, Math.floor((now - dailyActiveStageStartedAtMs) / 1000));
      setDailyStageElapsedBaseSeconds((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? elapsedForCurrent : value)));
    }

    setDailyTransitionDirection(direction);
    setDailyActiveStageIndex(nextIndex);

    const nextSolved = dailyStageSolveSeconds[nextIndex] !== null;
    if (dailyChallengeStarted && !dailyIsSolved && !nextSolved) {
      setDailyActiveStageStartedAtMs(now);
    } else {
      setDailyActiveStageStartedAtMs(null);
    }

    setTimeout(() => setDailyTransitionDirection(null), 240);
  }

  function goToNextDailyStageAuto(stageTimes: Array<number | null>) {
    if (!dailyChallenge) {
      return;
    }
    const nextIndex = stageTimes.findIndex((value, index) => value === null && index > dailyActiveStageIndex);
    if (nextIndex !== -1) {
      transitionToStage(nextIndex, "left");
    }
  }

  async function checkSession(
    puzzle: PuzzlePayload | null,
    filled: Set<number>,
    setIssues: (next: ValidationIssue[]) => void,
    setResult: (next: string) => void,
    onCorrect?: () => Promise<void>
  ) {
    if (!puzzle) {
      return;
    }
    try {
      const res = await checkPuzzle(puzzle.puzzleId, Array.from(filled));
      if (res.correct) {
        setIssues([]);
        setResult("✅ Correct solution!");
        if (onCorrect) {
          await onCorrect();
        }
      } else {
        setResult("❌ Not solved yet. Fix highlighted issue.");
        const simplified = simplifyIssues(
          res.issues.length ? res.issues : [{ code: "count_mismatch", message: "Incorrect square count.", cells: [] }]
        );
        setIssues(simplified);
      }
    } catch (err) {
      showError((err as Error).message);
    }
  }

  async function onCheckDaily() {
    await checkSession(dailyPuzzle, dailyFilled, setActiveDailyIssues, setActiveDailyResult, async () => {
      if (!dailyPuzzle || !dailyChallenge) {
        return;
      }

      const solveSeconds = stageSolveSecondsAt(dailyActiveStageIndex);
      setActiveDailyResult("");
      setDailyActiveStageStartedAtMs(null);
      setDailyStageSolveSeconds((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? solveSeconds : value)));
      setDailyStageElapsedBaseSeconds((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? solveSeconds : value)));
      const solvedSet = new Set(dailyFilled);
      setDailyFilledByStage((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? solvedSet : value)));

      const nextStageTimes = dailyStageSolveSeconds.map((value, index) => (index === dailyActiveStageIndex ? solveSeconds : value));
      const solvedAll = nextStageTimes.every((value) => value !== null);
      const finalTotal = solvedAll ? nextStageTimes.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null;

      const existingProgress = readJson<LocalDailyProgress>(dailyProgressKey(activeDailyDate));
      const nextStageSolutions = dailyChallenge.stages.map((_, index) => {
        if (index === dailyActiveStageIndex) {
          return Array.from(solvedSet);
        }
        return existingProgress?.stageSolutions[index] ?? null;
      });
      writeJson(dailyProgressKey(activeDailyDate), {
        challengeId: dailyChallenge.challengeId,
        startedAtMs: dailyChallengeStartedAtMs,
        stageSolveSeconds: nextStageTimes,
        stageSolutions: nextStageSolutions,
      } satisfies LocalDailyProgress);

      if (solvedAll && finalTotal !== null) {
        const history = readJson<LocalDailyHistoryEntry[]>(DAILY_HISTORY_KEY) ?? [];
        const filtered = history.filter((entry) => entry.date !== activeDailyDate);
        const nextHistory = [
          ...filtered,
          {
            date: activeDailyDate,
            challengeId: dailyChallenge.challengeId,
            stageSolveSeconds: nextStageTimes,
            totalSolveSeconds: finalTotal,
          },
        ].sort((a, b) => a.date.localeCompare(b.date));
        writeJson(DAILY_HISTORY_KEY, nextHistory);
        const nextStats = deriveStatsFromHistory(nextHistory);
        saveLocalStats(nextStats);
        setStats(nextStats);
      }

      if (solvedAll && finalTotal !== null) {
        setLastSolveSeconds(finalTotal);
        setDailySolvedSeconds(finalTotal);
        setWinModalOpen(true);
      } else {
        goToNextDailyStageAuto(nextStageTimes);
      }
    });
  }

  async function onCheckLoad() {
    await checkSession(loadPuzzle, loadFilled, setLoadIssues, setLoadResult);
  }

  async function copyCreateCodeToClipboard() {
    if (!latestCreateCode) {
      return;
    }
    try {
      await copyTextToClipboard(latestCreateCode);
      showSuccess("Puzzle code copied to clipboard.");
    } catch {
      showError("Could not copy code to clipboard.");
    }
  }

  async function copyTextToClipboard(value: string): Promise<void> {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }

    const textArea = document.createElement("textarea");
    textArea.value = value;
    textArea.setAttribute("readonly", "true");
    textArea.style.position = "fixed";
    textArea.style.opacity = "0";
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const success = document.execCommand("copy");
    document.body.removeChild(textArea);
    if (!success) {
      throw new Error("copy failed");
    }
  }

  async function onShareDailyResult() {
    if (lastSolveSeconds === null) {
      return;
    }
    const puzzleDate = dailyChallenge?.date ?? today;
    const stageLabels = dailyChallenge?.stages.map((stage) => stage.stageLabel || `${stage.rows}×${stage.cols}`) ?? ["6×6", "8×8", "10×10"];
    const stageLines = stageLabels.map((label, index) => `⏱️ ${label}: ${formatSeconds(dailyStageSolveSeconds[index] ?? 0)}`);
    const shareText = [
      `Evolvle ${puzzleDate}`,
      ...stageLines,
      `⏱️ Total: ${formatSeconds(lastSolveSeconds)}`,
    ].join("\n");

    setShareResultBusy(true);
    try {
      await copyTextToClipboard(shareText);

      const ua = navigator.userAgent.toLowerCase();
      const mobileShare = /iphone|ipad|ipod|android/.test(ua);
      if (mobileShare && navigator.share) {
        try {
          await navigator.share({ text: shareText });
        } catch {
        }
      }
      showSuccess("Daily result copied to clipboard.");
    } catch {
      showError("Could not share result.");
    } finally {
      setShareResultBusy(false);
    }
  }

  function closeRulesModal() {
    localStorage.setItem(RULES_SEEN_KEY, "1");
    setRulesModalOpen(false);
  }

  function onResetDaily() {
    if (!dailyPuzzle || !dailyChallenge) {
      return;
    }
    setActiveDailyFilled(initialFilled(dailyPuzzle));
    setActiveDailyIssues([]);
    setActiveDailyResult("");
    setDailyStageElapsedBaseSeconds((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? 0 : value)));
    if (dailyChallengeStarted && dailyStageSolveSeconds[dailyActiveStageIndex] === null) {
      setDailyActiveStageStartedAtMs(Date.now());
    }
    const existingProgress = readJson<LocalDailyProgress>(dailyProgressKey(activeDailyDate));
    const nextSolutions = dailyChallenge?.stages.map((_, index) => (index === dailyActiveStageIndex ? null : existingProgress?.stageSolutions[index] ?? null)) ?? [];
    const nextTimes = dailyStageSolveSeconds.map((value, index) => (index === dailyActiveStageIndex ? null : value));
    writeJson(dailyProgressKey(activeDailyDate), {
      challengeId: dailyChallenge.challengeId,
      startedAtMs: dailyChallengeStartedAtMs,
      stageSolveSeconds: nextTimes,
      stageSolutions: nextSolutions,
    } satisfies LocalDailyProgress);
  }

  if (loading) {
    return <div className="page">{busyMessage}</div>;
  }

  const showFullScreen = location.pathname === "/";

  return (
    <div className="app-shell">
      {!showFullScreen && (
        <div className="site-bg" aria-hidden="true">
          <div className="wordle-bg wordle-bg-main" />
          <div className="wordle-bg wordle-bg-grid" />
          <div className="wordle-bg wordle-bg-vignette" />
        </div>
      )}

      {!showFullScreen && (
        <AppNav
          activeTab={activeTab}
          onNavigate={goToTab}
          onBrandClick={goHome}
          onOpenRules={() => setRulesModalOpen(true)}
          onOpenStats={() => setStatsModalOpen(true)}
        />
      )}

      <main className={showFullScreen ? "page page-full" : "page page-topbar"}>
        <Routes>
          <Route
            path="/"
            element={
              <HomePage
                puzzleNumber={dailyChallenge?.stages.length ? String(dailyChallenge.stages[0].seed + 1) : null}
                todayLabel={landingDateLabel}
                onStartDaily={() => navigate("/daily")}
              />
            }
          />
          <Route
            path="/daily"
            element={
              <DailyPage
                challenge={dailyChallenge}
                activeStageIndex={dailyActiveStageIndex}
                filled={dailyFilled}
                issues={dailyIssues}
                result={dailyResult}
                stageSolveSeconds={dailyStageSolveSeconds}
                totalElapsedSeconds={totalElapsedSeconds}
                totalSolvedSeconds={dailySolvedSeconds}
                transitionDirection={dailyTransitionDirection}
                onFilledChange={setActiveDailyFilled}
                onCheck={() => void onCheckDaily()}
                onReset={onResetDaily}
                hasStarted={dailyHasStarted}
                statusLoading={dailyStatusLoading}
                onStartTimer={() => void onStartDailyTimer()}
                onPrevStage={() => transitionToStage(dailyActiveStageIndex - 1, "right")}
                onNextStage={() => transitionToStage(dailyActiveStageIndex + 1, "left")}
                onSelectStage={(index) => transitionToStage(index, index < dailyActiveStageIndex ? "right" : "left")}
                onShareResult={() => void onShareDailyResult()}
                shareBusy={shareResultBusy}
              />
            }
          />
          <Route
            path="/create"
            element={
              <CreatePage
                sandboxRows={sandboxRows}
                setSandboxRows={setSandboxRows}
                sandboxCols={sandboxCols}
                setSandboxCols={setSandboxCols}
                sandboxTool={sandboxTool}
                setSandboxTool={setSandboxTool}
                sandboxBlocks={sandboxBlocks}
                setSandboxBlocks={setSandboxBlocks}
                sandboxShaded={sandboxShaded}
                setSandboxShaded={setSandboxShaded}
                sandboxArrows={sandboxArrows}
                setSandboxArrows={setSandboxArrows}
                onCreateSandbox={() => void createSandboxPuzzle()}
                latestCreateCode={latestCreateCode}
                onCopyCreateCode={() => void copyCreateCodeToClipboard()}
                onSandboxCommit={commitSandboxSnapshot}
              />
            }
          />
          <Route
            path="/load"
            element={
              <LoadPage
                shareCode={shareCode}
                setShareCode={setShareCode}
                onLoadByCode={() => void loadByCode()}
                puzzle={loadPuzzle}
                filled={loadFilled}
                issues={loadIssues}
                result={loadResult}
                onFilledChange={setLoadFilledWithFeedbackClear}
                onCheck={() => void onCheckLoad()}
                onReset={() => {
                  if (!loadPuzzle) {
                    return;
                  }
                  setLoadFilled(initialFilled(loadPuzzle));
                  setLoadIssues([]);
                  setLoadResult("");
                }}
              />
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      {toast && <div className={toast.kind === "error" ? "toast toast-error" : "toast toast-success"}>{toast.message}</div>}

      {rulesModalOpen && (
        <div className="modal-overlay" onClick={closeRulesModal}>
          <div className="rules-modal" onClick={(event) => event.stopPropagation()}>
            <h3>How to Play Evolvle</h3>

            <div className="rule-definitions">
              <p><strong>Blocks</strong> are the blue squares you fill in to solve the puzzle.</p>
              <p><strong>Polyominoes</strong> are groups of edge-connected blocks.</p>
              <p><strong>Shaded squares</strong> are clue cells that must stay empty.</p>
            </div>

            <div className="rule-example">
              <img className="rule-diagram-image" src="/rules/polyomino-rule.svg" alt="Polyomino rule example" />
              <p><strong>Polyomino rule:</strong> Each polyomino must touch an arrow anchor.</p>
            </div>

            <div className="rule-example">
              <img className="rule-diagram-image" src="/rules/arrow-rule.svg" alt="Arrow rule example" />
              <p><strong>Arrow rule:</strong> Each arrow must have at least two polyominoes touching it.</p>
            </div>

            <div className="rule-example">
              <img className="rule-diagram-image" src="/rules/shape-rule.svg" alt="Shape rule example" />
              <p><strong>Shape rule:</strong> Along an arrow, the next polyomino must have one more block than the previous polyomino.</p>
            </div>

            <button onClick={closeRulesModal}>Got it</button>
          </div>
        </div>
      )}

      {statsModalOpen && (
        <div className="modal-overlay" onClick={() => setStatsModalOpen(false)}>
          <div className="stats-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-title-row">
              <h3>Your Stats</h3>
              <button className="modal-close" onClick={() => setStatsModalOpen(false)} aria-label="Close statistics">✕</button>
            </div>
            <div className="stats-grid">
              <div className="stats-tile"><strong>{stats.gamesPlayed}</strong><span>Puzzles Played</span></div>
              <div className="stats-tile"><strong>{stats.winRate}%</strong><span>Win %</span></div>
              <div className="stats-tile"><strong>{stats.currentStreak}</strong><span>Current Streak</span></div>
              <div className="stats-tile"><strong>{stats.maxStreak}</strong><span>Max Streak</span></div>
            </div>
            {solveGraph && (
              <div className="stats-history">
                <p className="meta-line">Recent solve times (last {recentSolveTimes.length})</p>
                <div className="time-graph-wrap" onMouseLeave={() => setHoveredPoint(null)}>
                  <svg className="time-graph" viewBox={`0 0 ${solveGraph.width} ${solveGraph.height}`} role="img" aria-label="Daily solve times chart">
                    <defs>
                      <linearGradient id="solveLineGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#8ec0ff" />
                        <stop offset="100%" stopColor="#4f7df2" />
                      </linearGradient>
                    </defs>

                    {solveGraph.yTicks.map((tick) => (
                      <g key={`y-${tick.value}`}>
                        <line
                          x1={solveGraph.paddingLeft}
                          y1={tick.y}
                          x2={solveGraph.paddingLeft + solveGraph.plotWidth}
                          y2={tick.y}
                          className="time-graph-grid"
                        />
                        <text x={solveGraph.paddingLeft - 8} y={tick.y + 4} textAnchor="end" className="time-graph-y-label">
                          {formatSeconds(tick.value)}
                        </text>
                      </g>
                    ))}

                    <line
                      x1={solveGraph.paddingLeft}
                      y1={solveGraph.paddingTop}
                      x2={solveGraph.paddingLeft}
                      y2={solveGraph.paddingTop + solveGraph.plotHeight}
                      className="time-graph-axis"
                    />
                    <line
                      x1={solveGraph.paddingLeft}
                      y1={solveGraph.paddingTop + solveGraph.plotHeight}
                      x2={solveGraph.paddingLeft + solveGraph.plotWidth}
                      y2={solveGraph.paddingTop + solveGraph.plotHeight}
                      className="time-graph-axis"
                    />

                    <path d={solveGraph.linePath} className="time-graph-line" />

                    {solveGraph.points.map((point, index) => (
                      <g key={`${point.puzzleDate}-${index}`}>
                        <circle
                          cx={point.x}
                          cy={point.y}
                          r="13"
                          className="time-graph-hit"
                          onMouseEnter={() => setHoveredPoint(point)}
                          onFocus={() => setHoveredPoint(point)}
                          tabIndex={0}
                          role="button"
                          aria-label={`${formatLongDate(point.puzzleDate)} solve time ${formatSeconds(point.solveSeconds)}`}
                        />
                        <circle cx={point.x} cy={point.y} r="5" className="time-graph-point" />
                        {(index % solveGraph.labelEvery === 0 || index === solveGraph.points.length - 1) && (
                          <text x={point.x} y={solveGraph.paddingTop + solveGraph.plotHeight + 18} textAnchor="middle" className="time-graph-x-label">
                            {formatChartDateLabel(point.puzzleDate)}
                          </text>
                        )}
                      </g>
                    ))}
                  </svg>

                  {hoveredPoint && (
                    <div
                      className="time-graph-tooltip"
                      style={{
                        left: `${clamp((hoveredPoint.x / solveGraph.width) * 100, 14, 86)}%`,
                        top: `${(hoveredPoint.y / solveGraph.height) * 100}%`,
                      }}
                    >
                      <strong>{formatLongDate(hoveredPoint.puzzleDate)}</strong>
                      <span>6x6: {formatSeconds(hoveredPoint.stageSolveSeconds?.[0] ?? 0)}</span>
                      <span>8x8: {formatSeconds(hoveredPoint.stageSolveSeconds?.[1] ?? 0)}</span>
                      <span>10x10: {formatSeconds(hoveredPoint.stageSolveSeconds?.[2] ?? 0)}</span>
                      <span>Total: {formatSeconds(hoveredPoint.challengeTotalSeconds ?? hoveredPoint.solveSeconds)}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {!recentSolveTimes.length && <p className="meta-line">Solve a few dailies to build your timing chart.</p>}
          </div>
        </div>
      )}

      {winModalOpen && (
        <div className="modal-overlay" onClick={() => setWinModalOpen(false)}>
          <div className="win-modal" onClick={(e) => e.stopPropagation()}>
            <h3>🎉 Daily Challenge Solved!</h3>
            <p>Great work across all three boards.</p>
            <p>
              Total Time: <strong>{lastSolveSeconds !== null ? formatSeconds(lastSolveSeconds) : "--:--"}</strong>
            </p>
            <p>
              Your Time: <strong>{lastSolveSeconds !== null ? formatSeconds(lastSolveSeconds) : "--:--"}</strong>
            </p>
            <div className="actions actions-centered">
              <button onClick={() => void onShareDailyResult()} disabled={shareResultBusy || lastSolveSeconds === null}>
                {shareResultBusy ? "Sharing..." : "Share Result"}
              </button>
              <button onClick={() => setWinModalOpen(false)}>Continue</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
