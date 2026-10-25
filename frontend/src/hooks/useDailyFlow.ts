import { useEffect, useRef, useState } from "react";

import { fetchPuzzleSolution, fetchTodayPuzzle } from "../lib/api";
import type { LocalDailyHistoryEntry, LocalDailyProgress, StageOutcome } from "../lib/appTypes";
import {
  formatIsoDateInEastern,
  initialFilled,
  isStageFinished,
  isStageSolved,
  puzzleNumberForDate,
  secondsUntilNextEasternMidnight,
  simplifyIssues,
  todayEasternIso,
} from "../lib/appUtils";
import { copyTextToClipboard } from "../lib/clipboard";
import { checkSubmission } from "../lib/boardValidation";
import { formatDurationAdaptive } from "../lib/time";
import type { DailyChallengePayload, PuzzlePayload, ValidationIssue } from "../lib/types";
import { DAILY_HISTORY_KEY, dailyProgressKey, readJson, writeJson } from "../lib/storage";

type Params = {
  showError: (message: string) => void;
  showSuccess: (message: string) => void;
};

const today = todayEasternIso();

const SOLVE_TIME_TIERS: ReadonlyArray<{ maxSeconds: number; emoji: string }> = [
  { maxSeconds: 30, emoji: "⚡" },
  { maxSeconds: 60, emoji: "🚀" },
  { maxSeconds: 2 * 60, emoji: "🚗" },
  { maxSeconds: 5 * 60, emoji: "🏃" },
  { maxSeconds: 10 * 60, emoji: "🚶" },
  { maxSeconds: 20 * 60, emoji: "🐢" },
];
const SOLVE_TIME_DEFAULT_EMOJI = "🐌";

function solveTimeEmoji(seconds: number): string {
  const tier = SOLVE_TIME_TIERS.find((t) => seconds < t.maxSeconds);
  return tier ? tier.emoji : SOLVE_TIME_DEFAULT_EMOJI;
}

export function useDailyFlow(params: Params) {
  const { showError, showSuccess } = params;

  const [dailyChallenge, setDailyChallenge] = useState<DailyChallengePayload | null>(null);
  const [dailyFilledByStage, setDailyFilledByStage] = useState<Set<number>[]>([]);
  const [dailyResultByStage, setDailyResultByStage] = useState<string[]>([]);
  const [dailyIssuesByStage, setDailyIssuesByStage] = useState<ValidationIssue[][]>([]);
  const [dailyStageSolveSeconds, setDailyStageSolveSeconds] = useState<StageOutcome[]>([]);
  const [dailyActiveStageIndex, setDailyActiveStageIndex] = useState(0);
  const [dailyChallengeStartedAtMs, setDailyChallengeStartedAtMs] = useState<number | null>(null);
  const [dailyStageStartedAtMs, setDailyStageStartedAtMs] = useState<Array<number | null>>([]);
  const [dailyTransitionDirection, setDailyTransitionDirection] = useState<"left" | "right" | null>(null);
  const [dailySolvedSeconds, setDailySolvedSeconds] = useState<number | null>(null);
  const [dailyFinishedElapsedSeconds, setDailyFinishedElapsedSeconds] = useState<number | null>(null);
  const [dailyChallengeStarted, setDailyChallengeStarted] = useState(false);
  const [dailyClockTick, setDailyClockTick] = useState(0);
  const [dailyStatusLoading, setDailyStatusLoading] = useState(false);
  /** True until the first fetch of today's challenge settles. */
  const [dailyLoading, setDailyLoading] = useState(true);
  /** A Check or Give Up waiting on the solution endpoint. */
  const [dailyActionBusy, setDailyActionBusy] = useState(false);
  const [winModalOpen, setWinModalOpen] = useState(false);
  const [giveUpConfirmOpen, setGiveUpConfirmOpen] = useState(false);
  const [lastSolveSeconds, setLastSolveSeconds] = useState<number | null>(null);
  const [dailyUnavailableMessage, setDailyUnavailableMessage] = useState<string>("");
  const [shareResultBusy, setShareResultBusy] = useState(false);
  const dailySolutionCacheRef = useRef<Map<string, Set<number> | null>>(new Map());
  const dailySolutionPendingRef = useRef<Map<string, Promise<Set<number> | null>>>(new Map());
  const dailyAutoSubmitRef = useRef(false);

  const dailyPuzzle = dailyChallenge?.stages[dailyActiveStageIndex] ?? null;
  const dailyFilled = dailyFilledByStage[dailyActiveStageIndex] ?? new Set<number>();
  const dailyResult = dailyResultByStage[dailyActiveStageIndex] ?? "";
  const dailyIssues = dailyIssuesByStage[dailyActiveStageIndex] ?? [];
  const dailyHasStarted = dailyChallengeStarted;
  const dailyIsSolved = dailySolvedSeconds !== null;
  const dailyChallengeFinished = dailyStageSolveSeconds.length > 0 && dailyStageSolveSeconds.every((value) => isStageFinished(value));
  const activeDailyDate = dailyChallenge?.date ?? today;

  const nowForDaily = Date.now() + dailyClockTick * 0;
  const nextDailyCountdownSeconds = secondsUntilNextEasternMidnight(nowForDaily);
  const activeStageRunningSeconds =
    dailyHasStarted && !dailyChallengeFinished && dailyStageStartedAtMs[dailyActiveStageIndex] !== null
      ? Math.max(0, Math.floor((nowForDaily - (dailyStageStartedAtMs[dailyActiveStageIndex] ?? nowForDaily)) / 1000))
      : 0;
  const totalElapsedSeconds =
    dailyIsSolved && dailySolvedSeconds !== null
      ? dailySolvedSeconds
      : dailyChallengeFinished && dailyFinishedElapsedSeconds !== null
      ? dailyFinishedElapsedSeconds
      : dailyHasStarted && dailyChallengeStartedAtMs !== null
      ? Math.max(0, Math.floor((nowForDaily - dailyChallengeStartedAtMs) / 1000))
      : activeStageRunningSeconds;

  function resetDaily(next: DailyChallengePayload) {
    const initialFilledByStage = next.stages.map((stage) => initialFilled(stage));
    setDailyChallenge(next);
    setDailyFilledByStage(initialFilledByStage);
    setDailyIssuesByStage(next.stages.map(() => []));
    setDailyResultByStage(next.stages.map(() => ""));
    setDailyStageSolveSeconds(next.stages.map(() => null));
    setDailyStageStartedAtMs(next.stages.map(() => null));
    setDailyActiveStageIndex(0);
    setDailyChallengeStartedAtMs(null);
    setDailyChallengeStarted(false);
    setDailyTransitionDirection(null);
    setDailySolvedSeconds(null);
    setDailyFinishedElapsedSeconds(null);
    setDailyStatusLoading(false);
    setWinModalOpen(false);
    setLastSolveSeconds(null);
    dailySolutionCacheRef.current.clear();
    dailySolutionPendingRef.current.clear();
    dailyAutoSubmitRef.current = false;
  }

  async function getDailySolutionCells(puzzleId: string): Promise<Set<number> | null> {
    const cached = dailySolutionCacheRef.current.get(puzzleId);
    if (cached !== undefined) {
      return cached;
    }

    const pending = dailySolutionPendingRef.current.get(puzzleId);
    if (pending) {
      return pending;
    }

    const request = (async () => {
      try {
        const response = await fetchPuzzleSolution(puzzleId);
        const solved = new Set(response.filledCells);
        dailySolutionCacheRef.current.set(puzzleId, solved);
        return solved;
      } catch {
        // Not cached, so a later Check or Give Up retries after a network blip.
        return null;
      } finally {
        dailySolutionPendingRef.current.delete(puzzleId);
      }
    })();

    dailySolutionPendingRef.current.set(puzzleId, request);
    return request;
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
      const stageStartedAt = (hasMatchingProgress ? progress.stageStartedAtMs ?? [] : []).slice(0, stageCount);
      while (stageStartedAt.length < stageCount) {
        stageStartedAt.push(null);
      }

      setDailyStageSolveSeconds(stageTimes);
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
        if (stageStartedAt[firstUnsolved] === null) {
          stageStartedAt[firstUnsolved] = correctedStart;
        }
        setDailyChallengeStarted(true);
      } else {
        setDailyChallengeStarted(correctedStart !== null || completed);
      }
      setDailyStageStartedAtMs(stageStartedAt);

      if (solved) {
        const history = readJson<LocalDailyHistoryEntry[]>(DAILY_HISTORY_KEY) ?? [];
        const matchingEntry = history.find((entry) => entry.date === activeDailyDate && entry.challengeId === dailyChallenge.challengeId);
        const fallback = solvedStageSecondsTotal(stageTimes);
        const completedElapsedSeconds = matchingEntry?.totalSolveSeconds ?? fallback;
        setDailySolvedSeconds(completedElapsedSeconds);
        setDailyFinishedElapsedSeconds(completedElapsedSeconds);
      } else if (completed) {
        const solvedFallback = solvedStageSecondsTotal(stageTimes);
        setDailySolvedSeconds(null);
        setDailyFinishedElapsedSeconds(progress?.finishedElapsedSeconds ?? solvedFallback);
      } else {
        setDailySolvedSeconds(null);
        setDailyFinishedElapsedSeconds(null);
      }
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setDailyStatusLoading(false);
    }
  }

  async function loadDaily() {
    setDailyLoading(true);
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
      setDailyLoading(false);
    }
  }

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
    if (!dailyChallenge?.stages.length) {
      return;
    }
    for (const stage of dailyChallenge.stages) {
      void getDailySolutionCells(stage.puzzleId);
    }
  }, [dailyChallenge?.challengeId]);

  useEffect(() => {
    const timer = setInterval(() => {
      setDailyClockTick((value) => value + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  function setActiveDailyIssues(next: ValidationIssue[]) {
    setDailyIssuesByStage((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? next : value)));
  }

  function setActiveDailyResult(next: string) {
    setDailyResultByStage((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? next : value)));
  }

  function setActiveDailyFilled(next: Set<number>) {
    setDailyFilledByStage((prev) => {
      const current = prev[dailyActiveStageIndex] ?? new Set<number>();
      if (current.size === next.size && [...current].every((value) => next.has(value))) {
        return prev;
      }
      return prev.map((value, index) => (index === dailyActiveStageIndex ? next : value));
    });
    setActiveDailyIssues([]);
    setActiveDailyResult("");
  }

  function stageSolveSecondsAt(index: number): number {
    const solved = dailyStageSolveSeconds[index];
    if (isStageSolved(solved)) {
      return solved;
    }
    const startedAtMs = dailyStageStartedAtMs[index] ?? null;
    if (startedAtMs !== null) {
      return Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
    }
    return 0;
  }

  function solvedStageSecondsTotal(outcomes: StageOutcome[]): number {
    return outcomes.reduce<number>((sum, value) => sum + (typeof value === "number" ? value : 0), 0);
  }

  function transitionToStage(nextIndex: number, direction: "left" | "right") {
    if (!dailyChallenge || nextIndex < 0 || nextIndex >= dailyChallenge.stages.length || nextIndex === dailyActiveStageIndex) {
      return;
    }

    const now = Date.now();

    setDailyTransitionDirection(direction);
    setDailyActiveStageIndex(nextIndex);

    const nextSolved = dailyStageSolveSeconds[nextIndex] !== null;
    if (dailyChallengeStarted && !dailyChallengeFinished && !nextSolved) {
      setDailyStageStartedAtMs((prev) => prev.map((value, index) => (index === nextIndex ? value ?? now : value)));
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

  function completeCurrentDailyStage(solveSeconds: number, solvedSet: Set<number>) {
    if (!dailyPuzzle || !dailyChallenge || dailyStageSolveSeconds[dailyActiveStageIndex] !== null) {
      return;
    }

    setActiveDailyIssues([]);
    setActiveDailyResult("");
    setDailyStageSolveSeconds((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? solveSeconds : value)));
    setDailyFilledByStage((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? solvedSet : value)));

    const nextStageTimes = dailyStageSolveSeconds.map((value, index) => (index === dailyActiveStageIndex ? solveSeconds : value));
    const solvedAll = nextStageTimes.every((value) => isStageSolved(value));
    const finishedAll = nextStageTimes.every((value) => value !== null);
    const finalTotal = solvedAll ? solvedStageSecondsTotal(nextStageTimes) : null;
    const completedElapsedSeconds = solvedAll || finishedAll
      ? (dailyChallengeStartedAtMs !== null
        ? Math.max(0, Math.floor((Date.now() - dailyChallengeStartedAtMs) / 1000))
        : finalTotal ?? solvedStageSecondsTotal(nextStageTimes))
      : null;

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
      finishedElapsedSeconds: completedElapsedSeconds,
      stageStartedAtMs: dailyStageStartedAtMs,
      stageSolveSeconds: nextStageTimes,
      stageSolutions: nextStageSolutions,
    } satisfies LocalDailyProgress);

    if (solvedAll && completedElapsedSeconds !== null) {
      const history = readJson<LocalDailyHistoryEntry[]>(DAILY_HISTORY_KEY) ?? [];
      const filtered = history.filter((entry) => entry.date !== activeDailyDate);
      const nextHistory = [
        ...filtered,
        {
          date: activeDailyDate,
          challengeId: dailyChallenge.challengeId,
          stageSolveSeconds: nextStageTimes,
          totalSolveSeconds: completedElapsedSeconds,
        },
      ].sort((a, b) => a.date.localeCompare(b.date));
      writeJson(DAILY_HISTORY_KEY, nextHistory);
    }

    if (solvedAll && completedElapsedSeconds !== null) {
      setLastSolveSeconds(completedElapsedSeconds);
      setDailySolvedSeconds(completedElapsedSeconds);
      setDailyFinishedElapsedSeconds(completedElapsedSeconds);
      setWinModalOpen(true);
    } else if (finishedAll) {
      setLastSolveSeconds(null);
      setDailySolvedSeconds(null);
      setDailyFinishedElapsedSeconds(completedElapsedSeconds);
      setActiveDailyResult("Challenge ended with at least one give up. Share result to post your X.");
    } else {
      goToNextDailyStageAuto(nextStageTimes);
    }
  }

  async function onCheckDaily() {
    if (!dailyPuzzle || !dailyChallenge || dailyActionBusy) {
      return;
    }

    setDailyActionBusy(true);
    let solutionCells: Set<number> | null = null;
    try {
      solutionCells = await getDailySolutionCells(dailyPuzzle.puzzleId);
    } finally {
      setDailyActionBusy(false);
    }
    if (!solutionCells) {
      showError("Could not validate solution right now.");
      return;
    }

    const validation = checkSubmission({
      rows: dailyPuzzle.rows,
      cols: dailyPuzzle.cols,
      givenSquares: dailyPuzzle.givenSquares,
      givenShaded: dailyPuzzle.givenShaded,
      arrowPaths: dailyPuzzle.arrowPaths,
    }, solutionCells, Array.from(dailyFilled));

    if (validation.correct) {
      setActiveDailyIssues([]);
      setActiveDailyResult("✅ Correct solution!");
      const solveSeconds = stageSolveSecondsAt(dailyActiveStageIndex);
      completeCurrentDailyStage(solveSeconds, new Set(dailyFilled));
      return;
    }

    setActiveDailyResult("❌ Not solved yet. Fix highlighted issue.");
    const simplified = simplifyIssues(
      validation.issues.length ? validation.issues : [{ code: "count_mismatch", message: "Incorrect square count.", cells: [] }]
    );
    setActiveDailyIssues(simplified);
  }

  useEffect(() => {
    if (!dailyPuzzle || !dailyChallenge || !dailyHasStarted || dailyStatusLoading || dailyChallengeFinished) {
      return;
    }
    if (dailyStageSolveSeconds[dailyActiveStageIndex] !== null) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const solutionCells = await getDailySolutionCells(dailyPuzzle.puzzleId);
        if (cancelled || dailyAutoSubmitRef.current) {
          return;
        }

        const validation = checkSubmission({
          rows: dailyPuzzle.rows,
          cols: dailyPuzzle.cols,
          givenSquares: dailyPuzzle.givenSquares,
          givenShaded: dailyPuzzle.givenShaded,
          arrowPaths: dailyPuzzle.arrowPaths,
        }, solutionCells, Array.from(dailyFilled));

        if (!validation.correct) {
          return;
        }

        dailyAutoSubmitRef.current = true;
        try {
          const solveSeconds = stageSolveSecondsAt(dailyActiveStageIndex);
          completeCurrentDailyStage(solveSeconds, new Set(dailyFilled));
        } finally {
          dailyAutoSubmitRef.current = false;
        }
      })();
    }, 100);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    dailyPuzzle?.puzzleId,
    dailyFilled,
    dailyHasStarted,
    dailyStatusLoading,
    dailyChallengeFinished,
    dailyActiveStageIndex,
    dailyStageSolveSeconds,
    dailyChallenge?.challengeId,
  ]);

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
    setDailyStageStartedAtMs((prev) => prev.map((value, index) => (index === 0 ? value ?? now : value)));
    writeJson(dailyProgressKey(activeDailyDate), {
      challengeId: dailyChallenge.challengeId,
      startedAtMs: now,
      finishedElapsedSeconds: null,
      stageStartedAtMs: dailyChallenge.stages.map((_, index) => (index === 0 ? now : null)),
      stageSolveSeconds: dailyStageSolveSeconds,
      stageSolutions: dailyChallenge.stages.map(() => null),
    } satisfies LocalDailyProgress);
  }

  async function onGiveUpDaily() {
    if (!dailyPuzzle || !dailyChallenge || dailyStatusLoading) {
      return;
    }
    if (dailyStageSolveSeconds[dailyActiveStageIndex] !== null) {
      return;
    }

    setGiveUpConfirmOpen(true);
  }

  async function onConfirmGiveUpDaily() {
    if (!dailyPuzzle || !dailyChallenge || dailyStatusLoading) {
      setGiveUpConfirmOpen(false);
      return;
    }
    if (dailyStageSolveSeconds[dailyActiveStageIndex] !== null) {
      setGiveUpConfirmOpen(false);
      return;
    }

    setGiveUpConfirmOpen(false);

    // Usually already cached by the auto-check, so the reveal is instant.
    setDailyActionBusy(true);
    let solved: Set<number> | null = null;
    try {
      solved = await getDailySolutionCells(dailyPuzzle.puzzleId);
    } finally {
      setDailyActionBusy(false);
    }
    if (!solved) {
      showError("Could not reveal solution.");
      return;
    }
    const solutionCells = Array.from(solved);

    setDailyStageSolveSeconds((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? "gave_up" : value)));
    const solutionSet = new Set(solutionCells);
    setDailyFilledByStage((prev) => prev.map((value, index) => (index === dailyActiveStageIndex ? solutionSet : value)));
    setActiveDailyIssues([]);
    setActiveDailyResult("❌ Marked as give up for this board. Solution revealed.");

    const existingProgress = readJson<LocalDailyProgress>(dailyProgressKey(activeDailyDate));
    const nextSolutions = dailyChallenge.stages.map((_, index) => (
      index === dailyActiveStageIndex ? solutionCells : existingProgress?.stageSolutions[index] ?? null
    ));
    const nextStageTimes = dailyStageSolveSeconds.map((value, index) => (index === dailyActiveStageIndex ? "gave_up" : value));
    const finishedAll = nextStageTimes.every((value) => value !== null);
    const completedElapsedSeconds = finishedAll
      ? (dailyChallengeStartedAtMs !== null
        ? Math.max(0, Math.floor((Date.now() - dailyChallengeStartedAtMs) / 1000))
        : solvedStageSecondsTotal(nextStageTimes))
      : null;
    writeJson(dailyProgressKey(activeDailyDate), {
      challengeId: dailyChallenge.challengeId,
      startedAtMs: dailyChallengeStartedAtMs,
      finishedElapsedSeconds: completedElapsedSeconds,
      stageStartedAtMs: dailyStageStartedAtMs,
      stageSolveSeconds: nextStageTimes,
      stageSolutions: nextSolutions,
    } satisfies LocalDailyProgress);

    if (finishedAll) {
      setLastSolveSeconds(null);
      setDailySolvedSeconds(null);
      setDailyFinishedElapsedSeconds(completedElapsedSeconds);
      showSuccess("Daily challenge ended. Share to post your result with X.");
      return;
    }

    goToNextDailyStageAuto(nextStageTimes);
  }

  async function onShareDailyResult() {
    if (!dailyChallengeFinished) {
      return;
    }
    const puzzleDate = dailyChallenge?.date ?? today;
    const puzzleDateLabel = formatIsoDateInEastern(puzzleDate, "short");
    const puzzleNumber = puzzleNumberForDate(puzzleDate);
    const stageLabels = dailyChallenge?.stages.map((stage) => stage.stageLabel || `${stage.rows}×${stage.cols}`) ?? ["6×6", "8×8", "10×10"];
    const stageLines = stageLabels.map((label, index) => {
      const outcome = dailyStageSolveSeconds[index] ?? null;
      if (isStageSolved(outcome)) {
        return `${solveTimeEmoji(outcome)} ${label}: ${formatDurationAdaptive(outcome)}`;
      }
      if (outcome === "gave_up") {
        return `❌ ${label}: X`;
      }
      return `⬜ ${label}: --:--`;
    });
    const solvedAll = dailyStageSolveSeconds.every((value) => isStageSolved(value));
    const solvedTotal = solvedAll
      ? dailySolvedSeconds ?? solvedStageSecondsTotal(dailyStageSolveSeconds)
      : null;
    const shareText = [
      `Evolvle ${puzzleDateLabel} (#${puzzleNumber})`,
      ...stageLines,
      solvedTotal !== null ? `⏱️ Total: ${formatDurationAdaptive(solvedTotal)}` : "❌ Total: N/A",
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

  function onResetDaily() {
    if (!dailyPuzzle || !dailyChallenge) {
      return;
    }
    setActiveDailyFilled(initialFilled(dailyPuzzle));
    setActiveDailyIssues([]);
    setActiveDailyResult("");
    const existingProgress = readJson<LocalDailyProgress>(dailyProgressKey(activeDailyDate));
    const nextSolutions = dailyChallenge.stages.map((_, index) => (index === dailyActiveStageIndex ? null : existingProgress?.stageSolutions[index] ?? null));
    const nextTimes = dailyStageSolveSeconds.map((value, index) => (index === dailyActiveStageIndex ? null : value));
    writeJson(dailyProgressKey(activeDailyDate), {
      challengeId: dailyChallenge.challengeId,
      startedAtMs: dailyChallengeStartedAtMs,
      finishedElapsedSeconds: null,
      stageStartedAtMs: dailyStageStartedAtMs,
      stageSolveSeconds: nextTimes,
      stageSolutions: nextSolutions,
    } satisfies LocalDailyProgress);
    setDailyFinishedElapsedSeconds(null);
  }

  return {
    dailyChallenge,
    dailyUnavailableMessage,
    dailyActiveStageIndex,
    dailyFilled,
    dailyIssues,
    dailyResult,
    dailyStageSolveSeconds,
    totalElapsedSeconds,
    dailySolvedSeconds,
    dailyChallengeFinished,
    dailyTransitionDirection,
    dailyHasStarted,
    dailyStatusLoading,
    dailyLoading,
    dailyActionBusy,
    setActiveDailyFilled,
    onCheckDaily,
    onGiveUpDaily,
    onResetDaily,
    onStartDailyTimer,
    transitionToStage,
    onShareDailyResult,
    shareResultBusy,
    winModalOpen,
    setWinModalOpen,
    giveUpConfirmOpen,
    setGiveUpConfirmOpen,
    onConfirmGiveUpDaily,
    lastSolveSeconds,
    nextDailyCountdownSeconds,
  };
}
