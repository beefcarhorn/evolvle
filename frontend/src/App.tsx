import { useEffect, useRef, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import AppNav from "./components/AppNav";
import {
  checkPuzzle,
  createManualPuzzle,
  fetchPuzzleSolution,
  fetchPuzzleByCode,
  fetchTodayPuzzle,
} from "./lib/api";
import type { DailyChallengePayload, PuzzlePayload, ValidationIssue } from "./lib/types";
import { formatDurationAdaptive } from "./lib/time";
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
type StageOutcome = number | "gave_up" | null;

type SandboxSnapshot = {
  blocks: number[];
  shaded: number[];
  arrows: number[][];
};

type Toast = {
  kind: "error" | "success";
  message: string;
};

type LocalDailyProgress = {
  challengeId: string;
  startedAtMs: number | null;
  stageSolveSeconds: StageOutcome[];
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

function isStageSolved(outcome: StageOutcome): outcome is number {
  return typeof outcome === "number";
}

function isStageFinished(outcome: StageOutcome): boolean {
  return outcome !== null;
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

function clampSnapshotToBoard(snapshot: SandboxSnapshot, maxIdx: number): SandboxSnapshot {
  return {
    blocks: snapshot.blocks.filter((index) => index >= 0 && index < maxIdx),
    shaded: snapshot.shaded.filter((index) => index >= 0 && index < maxIdx),
    arrows: snapshot.arrows
      .map((path) => path.filter((index) => index >= 0 && index < maxIdx))
      .filter((path) => path.length >= 2),
  };
}

function resizeWouldMutateSnapshot(
  snapshot: SandboxSnapshot,
  fromCols: number,
  toRows: number,
  toCols: number,
): "remove" | "warp" | null {
  const indices = [
    ...snapshot.blocks,
    ...snapshot.shaded,
    ...snapshot.arrows.flat(),
  ];

  for (const index of indices) {
    const row = Math.floor(index / fromCols);
    const col = index % fromCols;
    if (row >= toRows || col >= toCols) {
      return "remove";
    }
    const remappedIndex = row * toCols + col;
    if (remappedIndex !== index) {
      return "warp";
    }
  }

  return null;
}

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

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [busyMessage, setBusyMessage] = useState("Preparing daily challenge...");
  const [toast, setToast] = useState<Toast | null>(null);
  const [toastQueue, setToastQueue] = useState<Toast[]>([]);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);

  const [dailyChallenge, setDailyChallenge] = useState<DailyChallengePayload | null>(null);
  const [dailyFilledByStage, setDailyFilledByStage] = useState<Set<number>[]>([]);
  const [dailyResultByStage, setDailyResultByStage] = useState<string[]>([]);
  const [dailyIssuesByStage, setDailyIssuesByStage] = useState<ValidationIssue[][]>([]);
  const [dailyStageSolveSeconds, setDailyStageSolveSeconds] = useState<StageOutcome[]>([]);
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
  const [dailyUnavailableMessage, setDailyUnavailableMessage] = useState<string>("");

  const [loadPuzzle, setLoadPuzzle] = useState<PuzzlePayload | null>(null);
  const [loadFilled, setLoadFilled] = useState<Set<number>>(new Set());
  const [loadResult, setLoadResult] = useState<string>("");
  const [loadIssues, setLoadIssues] = useState<ValidationIssue[]>([]);

  const [shareCode, setShareCode] = useState("");
  const [latestCreateCode, setLatestCreateCode] = useState("");

  const [shareResultBusy, setShareResultBusy] = useState(false);
  const lastLoadedCodeFromUrlRef = useRef<string | null>(null);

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
  const dailyChallengeFinished = dailyStageSolveSeconds.length > 0 && dailyStageSolveSeconds.every((value) => isStageFinished(value));
  const canSandboxUndo = sandboxHistoryIndex > 0;
  const canSandboxRedo = sandboxHistoryIndex < sandboxHistory.length - 1;
  const activeDailyDate = dailyChallenge?.date ?? today;

  const nowForDaily = Date.now() + dailyClockTick * 0;
  const activeStageRunningSeconds =
    dailyHasStarted && !dailyChallengeFinished && dailyActiveStageStartedAtMs !== null
      ? Math.max(0, Math.floor((nowForDaily - dailyActiveStageStartedAtMs) / 1000))
      : 0;
  const totalElapsedSeconds =
    dailyHasStarted && !dailyChallengeFinished && dailyChallengeStartedAtMs !== null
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
    if (location.pathname !== "/load") {
      return;
    }
    const params = new URLSearchParams(location.search);
    const code = (params.get("code") || "").trim();
    if (!code) {
      return;
    }
    if (lastLoadedCodeFromUrlRef.current === code) {
      return;
    }
    lastLoadedCodeFromUrlRef.current = code;
    setShareCode(code);
    void loadByCodeValue(code);
  }, [location.pathname, location.search]);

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

    setSandboxHistory((prev) => {
      let changed = false;
      const next = prev.map((snapshot) => {
        const clamped = clampSnapshotToBoard(snapshot, maxIdx);
        if (!snapshotsEqual(snapshot, clamped)) {
          changed = true;
        }
        return clamped;
      });
      return changed ? next : prev;
    });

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

  function commitSandboxSnapshot() {
    requestAnimationFrame(() => {
      const rows = parseGridDimension(sandboxRows || "8");
      const cols = parseGridDimension(sandboxCols || "8");
      const nextSnapshot = clampSnapshotToBoard(snapshotFromCurrent(), rows * cols);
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

  function updateSandboxRows(nextValue: string) {
    if (!/^\d+$/.test(nextValue)) {
      return;
    }

    const currentRows = parseGridDimension(sandboxRows || "8");
    const currentCols = parseGridDimension(sandboxCols || "8");
    const nextRows = parseGridDimension(nextValue || String(currentRows));

    if (nextRows === currentRows) {
      setSandboxRows(nextValue);
      return;
    }

    const currentSnapshot = snapshotFromCurrent();
    const changeType = resizeWouldMutateSnapshot(currentSnapshot, currentCols, nextRows, currentCols);
    if (changeType === "remove") {
      showError("Resize blocked: this would remove existing board content.");
      return;
    }
    if (changeType === "warp") {
      showError("Resize blocked: this would warp existing board content.");
      return;
    }

    setSandboxRows(nextValue);
  }

  function updateSandboxCols(nextValue: string) {
    if (!/^\d+$/.test(nextValue)) {
      return;
    }

    const currentRows = parseGridDimension(sandboxRows || "8");
    const currentCols = parseGridDimension(sandboxCols || "8");
    const nextCols = parseGridDimension(nextValue || String(currentCols));

    if (nextCols === currentCols) {
      setSandboxCols(nextValue);
      return;
    }

    const currentSnapshot = snapshotFromCurrent();
    const changeType = resizeWouldMutateSnapshot(currentSnapshot, currentCols, currentRows, nextCols);
    if (changeType === "remove") {
      showError("Resize blocked: this would remove existing board content.");
      return;
    }
    if (changeType === "warp") {
      showError("Resize blocked: this would warp existing board content.");
      return;
    }

    setSandboxCols(nextValue);
  }

  function applySandboxSnapshot(snapshot: SandboxSnapshot, index: number) {
    const rows = parseGridDimension(sandboxRows || "8");
    const cols = parseGridDimension(sandboxCols || "8");
    const clamped = clampSnapshotToBoard(snapshot, rows * cols);
    setSandboxBlocks(new Set(clamped.blocks));
    setSandboxShaded(new Set(clamped.shaded));
    setSandboxArrows(clamped.arrows.map((path) => [...path]));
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
      setDailyStageElapsedBaseSeconds(stageTimes.map((value) => (isStageSolved(value) ? value : 0)));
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

      const completed = stageTimes.every((value) => value !== null);
      const solved = stageTimes.every((value) => isStageSolved(value));
      if (correctedStart !== null && !completed && firstUnsolved !== -1) {
        setDailyActiveStageStartedAtMs(correctedStart);
        setDailyChallengeStarted(true);
      } else {
        setDailyActiveStageStartedAtMs(null);
        setDailyChallengeStarted(correctedStart !== null || completed);
      }

      setDailySolvedSeconds(solved ? stageTimes.reduce((sum, value) => sum + (isStageSolved(value) ? value : 0), 0) : null);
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
      setDailyUnavailableMessage("");
      resetDaily(next);
    } catch (err) {
      const message = (err as Error).message || "Daily challenge unavailable.";
      setDailyChallenge(null);
      if (message.toLowerCase().includes("currently being generated")) {
        setDailyUnavailableMessage(message);
      } else {
        setDailyUnavailableMessage("Daily challenge unavailable.");
        showError(message);
      }
    } finally {
      setLoading(false);
    }
  }

  async function loadByCode() {
    const code = shareCode.trim();
    await loadByCodeValue(code);
  }

  async function loadByCodeValue(rawCode: string) {
    const code = rawCode.trim();
    if (!code) {
      return;
    }
    setLoading(true);
    setBusyMessage("Loading puzzle by code...");
    try {
      const next = await fetchPuzzleByCode(code);
      setShareCode(code);
      resetLoad(next);
      if (location.pathname === "/load") {
        navigate(`/load?code=${encodeURIComponent(code)}`, { replace: true });
      }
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
    if (isStageSolved(solved)) {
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
    if (dailyChallengeStarted && !dailyChallengeFinished && !nextSolved) {
      setDailyActiveStageStartedAtMs(now);
    } else {
      setDailyActiveStageStartedAtMs(null);
    }

    setTimeout(() => setDailyTransitionDirection(null), 240);
  }

  function goToNextDailyStageAuto(stageTimes: StageOutcome[]) {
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
      const solvedAll = nextStageTimes.every((value) => isStageSolved(value));
      const finishedAll = nextStageTimes.every((value) => value !== null);
      const finalTotal = solvedAll ? nextStageTimes.reduce<number>((sum, value) => sum + (isStageSolved(value) ? value : 0), 0) : null;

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
      }

      if (solvedAll && finalTotal !== null) {
        setLastSolveSeconds(finalTotal);
        setDailySolvedSeconds(finalTotal);
        setWinModalOpen(true);
      } else if (finishedAll) {
        setLastSolveSeconds(null);
        setDailySolvedSeconds(null);
        setActiveDailyResult("Challenge ended with at least one give up. Share result to post your X.");
      } else {
        goToNextDailyStageAuto(nextStageTimes);
      }
    });
  }

  async function onGiveUpDaily() {
    if (!dailyPuzzle || !dailyChallenge || dailyStatusLoading) {
      return;
    }
    if (dailyStageSolveSeconds[dailyActiveStageIndex] !== null) {
      return;
    }

    const confirmed = window.confirm("Give up on this board? It will be marked as X in your share result.");
    if (!confirmed) {
      return;
    }

    let solutionCells: number[] = [];
    try {
      const response = await fetchPuzzleSolution(dailyPuzzle.puzzleId);
      solutionCells = response.filledCells;
    } catch (err) {
      showError((err as Error).message || "Could not reveal solution.");
      return;
    }

    const elapsed = stageSolveSecondsAt(dailyActiveStageIndex);
    setDailyActiveStageStartedAtMs(null);
    setDailyStageSolveSeconds((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? "gave_up" : value)));
    setDailyStageElapsedBaseSeconds((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? elapsed : value)));
    const solutionSet = new Set(solutionCells);
    setDailyFilledByStage((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? solutionSet : value)));
    setActiveDailyIssues([]);
    setActiveDailyResult("❌ Marked as give up for this board. Solution revealed.");

    const existingProgress = readJson<LocalDailyProgress>(dailyProgressKey(activeDailyDate));
    const nextSolutions = dailyChallenge.stages.map((_, index) => (
      index === dailyActiveStageIndex ? solutionCells : existingProgress?.stageSolutions[index] ?? null
    ));
    const nextStageTimes = dailyStageSolveSeconds.map((value, index) => (index === dailyActiveStageIndex ? "gave_up" : value));
    writeJson(dailyProgressKey(activeDailyDate), {
      challengeId: dailyChallenge.challengeId,
      startedAtMs: dailyChallengeStartedAtMs,
      stageSolveSeconds: nextStageTimes,
      stageSolutions: nextSolutions,
    } satisfies LocalDailyProgress);

    const finishedAll = nextStageTimes.every((value) => value !== null);
    if (finishedAll) {
      setLastSolveSeconds(null);
      setDailySolvedSeconds(null);
      showSuccess("Daily challenge ended. Share to post your result with X.");
      return;
    }

    goToNextDailyStageAuto(nextStageTimes);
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

  async function copyCreateLinkToClipboard() {
    if (!latestCreateCode) {
      return;
    }
    try {
      const origin = window.location.origin;
      const url = `${origin}/load?code=${encodeURIComponent(latestCreateCode)}`;
      await copyTextToClipboard(url);
      showSuccess("Puzzle link copied to clipboard.");
    } catch {
      showError("Could not copy puzzle link.");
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
    if (!dailyChallengeFinished) {
      return;
    }
    const puzzleDate = dailyChallenge?.date ?? today;
    const stageLabels = dailyChallenge?.stages.map((stage) => stage.stageLabel || `${stage.rows}×${stage.cols}`) ?? ["6×6", "8×8", "10×10"];
    const stageLines = stageLabels.map((label, index) => {
      const outcome = dailyStageSolveSeconds[index] ?? null;
      if (isStageSolved(outcome)) {
        return `⏱️ ${label}: ${formatDurationAdaptive(outcome)}`;
      }
      if (outcome === "gave_up") {
        return `❌ ${label}: X`;
      }
      return `⬜ ${label}: --:--`;
    });
    const solvedAll = dailyStageSolveSeconds.every((value) => isStageSolved(value));
    const solvedTotal = solvedAll
      ? dailyStageSolveSeconds.reduce((sum, value) => sum + (isStageSolved(value) ? value : 0), 0)
      : null;
    const shareText = [
      `Evolvle ${puzzleDate}`,
      ...stageLines,
      solvedTotal !== null ? `⏱️ Total: ${formatDurationAdaptive(solvedTotal)}` : "❌ Total: X",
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
    return (
      <div className="app-shell">
        <div className="site-bg" aria-hidden="true">
          <div className="wordle-bg wordle-bg-main" />
          <div className="wordle-bg wordle-bg-grid" />
          <div className="wordle-bg wordle-bg-vignette" />
        </div>
        <main className="page page-topbar">
          <section className="feature-page-shell">
            <div className="feature-card tab-panel">
              <p className="meta-line">{busyMessage}</p>
            </div>
          </section>
        </main>
      </div>
    );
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
                unavailableMessage={dailyUnavailableMessage}
                activeStageIndex={dailyActiveStageIndex}
                filled={dailyFilled}
                issues={dailyIssues}
                result={dailyResult}
                stageSolveSeconds={dailyStageSolveSeconds}
                totalElapsedSeconds={totalElapsedSeconds}
                totalSolvedSeconds={dailySolvedSeconds}
                challengeFinished={dailyChallengeFinished}
                transitionDirection={dailyTransitionDirection}
                onFilledChange={setActiveDailyFilled}
                onCheck={() => void onCheckDaily()}
                onGiveUp={() => void onGiveUpDaily()}
                onReset={onResetDaily}
                hasStarted={dailyHasStarted}
                statusLoading={dailyStatusLoading}
                onStartTimer={() => void onStartDailyTimer()}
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
                setSandboxRows={updateSandboxRows}
                sandboxCols={sandboxCols}
                setSandboxCols={updateSandboxCols}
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
                onCopyCreateLink={() => void copyCreateLinkToClipboard()}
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

      {winModalOpen && (
        <div className="modal-overlay" onClick={() => setWinModalOpen(false)}>
          <div className="win-modal" onClick={(e) => e.stopPropagation()}>
            <h3>🎉 Daily Challenge Solved!</h3>
            <p>Great work across all three boards.</p>
            <p>
              Total Time: <strong>{lastSolveSeconds !== null ? formatDurationAdaptive(lastSolveSeconds) : "--:--"}</strong>
            </p>
            <p>
              Your Time: <strong>{lastSolveSeconds !== null ? formatDurationAdaptive(lastSolveSeconds) : "--:--"}</strong>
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
