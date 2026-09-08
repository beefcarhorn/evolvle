import { useEffect, useRef, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import AppNav from "./components/AppNav";
import {
  addFriend,
  checkPuzzle,
  createPasswordForEmail,
  createManualPuzzle,
  fetchDailyProgress,
  fetchDailyLeaderboard,
  fetchFriends,
  fetchMe,
  fetchPuzzleByCode,
  fetchTodayPuzzle,
  generatePuzzle,
  login,
  logout,
  oauthStartUrl,
  startEmailAuth,
  startPuzzle,
  submitSolved,
} from "./lib/api";
import type { DailyLeaderboardRow, Friend, PuzzlePayload, Stats, ValidationIssue } from "./lib/types";
import { TAB_PATHS, type NavTab } from "./lib/view";
import AccountPage from "./pages/AccountPage";
import CreatePage from "./pages/CreatePage";
import DailyPage from "./pages/DailyPage";
import FriendsPage from "./pages/FriendsPage";
import HomePage from "./pages/HomePage";
import LoadPage from "./pages/LoadPage";
import OAuthCallbackPage from "./pages/OAuthCallbackPage";

const today = new Date().toISOString().slice(0, 10);

type CreateMode = "random" | "sandbox";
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

type AccountStep = "entry" | "password" | "create_password" | "oauth_only" | "oauth_or_password";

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
  if (first === "create" || first === "load" || first === "friends" || first === "account") {
    return first;
  }
  if (first === "daily") {
    return "daily";
  }
  return "daily";
}

function parseIsoMs(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    return null;
  }
  return ms;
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

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [busyMessage, setBusyMessage] = useState("Loading daily puzzle...");
  const [toast, setToast] = useState<Toast | null>(null);
  const [toastQueue, setToastQueue] = useState<Toast[]>([]);

  const [dailyPuzzle, setDailyPuzzle] = useState<PuzzlePayload | null>(null);
  const [dailyFilled, setDailyFilled] = useState<Set<number>>(new Set());
  const [dailyResult, setDailyResult] = useState<string>("");
  const [dailyIssues, setDailyIssues] = useState<ValidationIssue[]>([]);
  const [timerStartedAtMs, setTimerStartedAtMs] = useState<number | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [dailySolvedSeconds, setDailySolvedSeconds] = useState<number | null>(null);
  const [dailyStatusLoading, setDailyStatusLoading] = useState(false);
  const [winModalOpen, setWinModalOpen] = useState(false);
  const [lastSolveSeconds, setLastSolveSeconds] = useState<number | null>(null);

  const [createPuzzle, setCreatePuzzle] = useState<PuzzlePayload | null>(null);
  const [createFilled, setCreateFilled] = useState<Set<number>>(new Set());
  const [createResult, setCreateResult] = useState<string>("");
  const [createIssues, setCreateIssues] = useState<ValidationIssue[]>([]);

  const [loadPuzzle, setLoadPuzzle] = useState<PuzzlePayload | null>(null);
  const [loadFilled, setLoadFilled] = useState<Set<number>>(new Set());
  const [loadResult, setLoadResult] = useState<string>("");
  const [loadIssues, setLoadIssues] = useState<ValidationIssue[]>([]);

  const [shareCode, setShareCode] = useState("");
  const [latestCreateCode, setLatestCreateCode] = useState("");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [accountStep, setAccountStep] = useState<AccountStep>("entry");
  const [accountMessage, setAccountMessage] = useState("");
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountProviders, setAccountProviders] = useState<Array<"google">>([]);
  const [meLoading, setMeLoading] = useState(true);
  const [me, setMe] = useState<{ email: string } | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);

  const [friendEmail, setFriendEmail] = useState("");
  const [friends, setFriends] = useState<Friend[]>([]);
  const [leaderboard, setLeaderboard] = useState<DailyLeaderboardRow[]>([]);

  const [createMode, setCreateMode] = useState<CreateMode>("random");
  const [createSize, setCreateSize] = useState("8");
  const [createRows, setCreateRows] = useState("8");
  const [createCols, setCreateCols] = useState("8");
  const [createMinArrows, setCreateMinArrows] = useState("2");
  const [createUseSize, setCreateUseSize] = useState(true);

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
  const dailyHasStarted = timerStartedAtMs !== null;
  const dailyIsSolved = dailySolvedSeconds !== null;
  const canSandboxUndo = sandboxHistoryIndex > 0;
  const canSandboxRedo = sandboxHistoryIndex < sandboxHistory.length - 1;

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
    void loadDaily();
    void hydrateMe();
  }, []);

  useEffect(() => {
    if (!dailyPuzzle || dailyPuzzle.source !== "daily") {
      return;
    }
    if (!me) {
      setDailyStatusLoading(false);
      return;
    }
    void hydrateDailyProgress();
  }, [dailyPuzzle?.puzzleId, dailyPuzzle?.source, me?.email]);

  useEffect(() => {
    if (timerStartedAtMs === null) {
      return;
    }
    const timer = setInterval(() => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - timerStartedAtMs) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [timerStartedAtMs]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(location.pathname === "/create" && createMode === "sandbox")) {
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
  }, [location.pathname, createMode, sandboxHistoryIndex, sandboxHistory]);

  function goToTab(tab: NavTab) {
    navigate(TAB_PATHS[tab]);
  }

  function goHome() {
    navigate("/");
  }

  function resetAccountFlow(nextEmail?: string) {
    setEmail(nextEmail ?? "");
    setPassword("");
    setAccountStep("entry");
    setAccountMessage("");
    setAccountProviders([]);
  }

  const landingDateLabel = new Intl.DateTimeFormat(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${today}T00:00:00`));

  const landingFooter = "Evolvle · Daily Evolmino · Built for focused puzzle play";

  function resetDaily(next: PuzzlePayload) {
    setDailyPuzzle(next);
    setDailyFilled(initialFilled(next));
    setDailyIssues([]);
    setDailyResult("");
    setTimerStartedAtMs(null);
    setElapsedSeconds(0);
    setDailySolvedSeconds(null);
    setDailyStatusLoading(!!me);
    setWinModalOpen(false);
    setLastSolveSeconds(null);
  }

  function resetCreate(next: PuzzlePayload) {
    setCreatePuzzle(next);
    setCreateFilled(initialFilled(next));
    setCreateIssues([]);
    setCreateResult("");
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
    if (!dailyPuzzle) {
      return;
    }
    setDailyStatusLoading(true);
    try {
      const progress = await fetchDailyProgress(today);
      const startedAt = parseIsoMs(progress.startedAt ?? undefined);
      if (progress.started && startedAt !== null) {
        const serverNow = parseIsoMs(progress.serverNow);
        const clientNow = Date.now();
        const correctedStart = serverNow === null ? startedAt : startedAt + (clientNow - serverNow);
        setTimerStartedAtMs(correctedStart);
        setElapsedSeconds(Math.max(0, Math.floor((clientNow - correctedStart) / 1000)));
      } else {
        setTimerStartedAtMs(null);
        setElapsedSeconds(0);
      }

      if (progress.solved && progress.bestSolveSeconds !== null) {
        setDailySolvedSeconds(progress.bestSolveSeconds);
        setElapsedSeconds(progress.bestSolveSeconds);
        setTimerStartedAtMs(null);
        if (progress.solutionCells?.length) {
          setDailyFilled(new Set(progress.solutionCells));
        }
      } else {
        setDailySolvedSeconds(null);
      }
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setDailyStatusLoading(false);
    }
  }

  async function loadDaily() {
    setLoading(true);
    setBusyMessage("Loading daily Evolvle puzzle...");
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

  async function createRandomPuzzle() {
    setLoading(true);
    setBusyMessage("Generating random puzzle...");
    try {
      const minArrows = Math.max(1, parseInt(createMinArrows || "2", 10));
      const next = createUseSize
        ? await generatePuzzle({ size: Math.max(4, parseInt(createSize || "8", 10)), minArrows })
        : await generatePuzzle({
            rows: Math.max(4, parseInt(createRows || "8", 10)),
            cols: Math.max(4, parseInt(createCols || "8", 10)),
            minArrows,
          });
      resetCreate(next);
      syncSandboxFromPuzzle(next);
      setCreateMode("sandbox");
      setLatestCreateCode(next.puzzleId);
      showSuccess(`Created puzzle code: ${next.puzzleId}`);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function createSandboxPuzzle() {
    const rows = Math.max(4, parseInt(sandboxRows || "8", 10));
    const cols = Math.max(4, parseInt(sandboxCols || "8", 10));

    setLoading(true);
    setBusyMessage("Saving sandbox puzzle...");
    try {
      const next = await createManualPuzzle({
        rows,
        cols,
        givenSquares: Array.from(sandboxBlocks),
        givenShaded: Array.from(sandboxShaded),
        solutionCells: Array.from(sandboxBlocks),
        arrowPaths: sandboxArrows,
      });
      setLatestCreateCode(next.puzzleId);
      resetCreate(next);
      showSuccess(`Sandbox puzzle created: ${next.puzzleId}`);
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function hydrateMe() {
    try {
      const response = await fetchMe();
      setMe({ email: response.user.email });
      setStats(response.stats);
      const [nextFriends, nextLeaderboard] = await Promise.all([fetchFriends(), fetchDailyLeaderboard(today)]);
      setFriends(nextFriends);
      setLeaderboard(nextLeaderboard);
    } catch {
      setMe(null);
      setStats(null);
      setFriends([]);
      setLeaderboard([]);
    } finally {
      setMeLoading(false);
    }
  }

  async function onStartDailyTimer() {
    if (!dailyPuzzle) {
      return;
    }
    if (dailyStatusLoading || dailyIsSolved) {
      return;
    }
    if (dailyPuzzle.source === "daily" && timerStartedAtMs !== null) {
      return;
    }

    if (me) {
      try {
        const started = await startPuzzle(dailyPuzzle.puzzleId);
        const startedAt = parseIsoMs(started.startedAt) ?? Date.now();
        setTimerStartedAtMs(startedAt);
        setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
        return;
      } catch {
      }
    }

    const now = Date.now();
    setTimerStartedAtMs(now);
    setElapsedSeconds(0);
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
    await checkSession(dailyPuzzle, dailyFilled, setDailyIssues, setDailyResult, async () => {
      const solveSeconds = timerStartedAtMs === null ? 0 : Math.max(0, Math.floor((Date.now() - timerStartedAtMs) / 1000));
      setLastSolveSeconds(solveSeconds);
      setDailySolvedSeconds(solveSeconds);
      setWinModalOpen(true);
      if (me && dailyPuzzle && dailyPuzzle.source === "daily") {
        const updated = await submitSolved({
          puzzleId: dailyPuzzle.puzzleId,
          date: dailyPuzzle.date,
          filledCells: Array.from(dailyFilled),
          solveSeconds,
        });
        setStats(updated);
        setLeaderboard(await fetchDailyLeaderboard(today));
      }
    });
  }

  async function onCheckCreate() {
    await checkSession(createPuzzle, createFilled, setCreateIssues, setCreateResult);
  }

  async function onCheckLoad() {
    await checkSession(loadPuzzle, loadFilled, setLoadIssues, setLoadResult);
  }

  async function onLogin() {
    try {
      const res = await login(email, password);
      showSuccess(res.message ?? "Login successful.");
      resetAccountFlow();
      await hydrateMe();
      navigate("/");
    } catch (err) {
      showError((err as Error).message);
    }
  }

  async function onStartEmail() {
    const emailValue = email.trim().toLowerCase();
    if (!emailValue) {
      return;
    }
    setAccountBusy(true);
    try {
      const res = await startEmailAuth(emailValue);
      setEmail(res.email);
      setPassword("");
      setAccountMessage(res.message);
      setAccountProviders(res.providers);
      if (res.mode === "new") {
        setAccountStep("create_password");
      } else if (res.mode === "password") {
        setAccountStep("password");
      } else if (res.mode === "oauth_only") {
        setAccountStep("oauth_only");
      } else {
        setAccountStep("oauth_or_password");
      }
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setAccountBusy(false);
    }
  }

  async function onCreatePassword() {
    const emailValue = email.trim().toLowerCase();
    if (!emailValue) {
      return;
    }
    setAccountBusy(true);
    try {
      const res = await createPasswordForEmail(emailValue, password);
      showSuccess(res.message ?? "Signed in.");
      resetAccountFlow();
      await hydrateMe();
      navigate("/");
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setAccountBusy(false);
    }
  }

  function onOAuthLogin(provider: "google") {
    const emailValue = email.trim().toLowerCase();
    if (!emailValue) {
      showError("Enter your email first.");
      return;
    }
    const url = oauthStartUrl(provider, emailValue);
    window.location.assign(url);
  }

  async function onOAuthCallbackSuccess(message?: string) {
    await hydrateMe();
    resetAccountFlow();
    showSuccess(message ?? "Signed in.");
    navigate("/");
  }

  function onOAuthCallbackError(message: string) {
    showError(message);
    navigate("/account");
  }

  async function onLogout() {
    await logout();
    setMe(null);
    setStats(null);
    setFriends([]);
    setLeaderboard([]);
    resetAccountFlow();
    showSuccess("Logged out.");
  }

  async function onAddFriend() {
    const value = friendEmail.trim();
    if (!value) {
      return;
    }
    try {
      await addFriend(value);
      setFriendEmail("");
      setFriends(await fetchFriends());
      setLeaderboard(await fetchDailyLeaderboard(today));
      showSuccess("Friend added.");
    } catch (err) {
      showError((err as Error).message);
    }
  }

  async function copyCreateCodeToClipboard() {
    if (!latestCreateCode) {
      return;
    }
    try {
      await navigator.clipboard.writeText(latestCreateCode);
      showSuccess("Puzzle code copied to clipboard.");
    } catch {
      showError("Could not copy code to clipboard.");
    }
  }

  function applySandboxSize() {
    const rows = Math.max(4, parseInt(sandboxRows || "8", 10));
    const cols = Math.max(4, parseInt(sandboxCols || "8", 10));
    const maxIdx = rows * cols;
    setSandboxBlocks((prev) => new Set([...prev].filter((i) => i < maxIdx)));
    setSandboxShaded((prev) => new Set([...prev].filter((i) => i < maxIdx)));
    setSandboxArrows((prev) => prev.map((p) => p.filter((i) => i < maxIdx)).filter((p) => p.length >= 2));
    commitSandboxSnapshot();
  }

  if (loading) {
    return <div className="page">{busyMessage}</div>;
  }

  const showFullScreen = location.pathname === "/" || location.pathname === "/account" || location.pathname === "/auth/oauth-callback";

  return (
    <div className="app-shell">
      {!showFullScreen && <AppNav activeTab={activeTab} onNavigate={goToTab} onBrandClick={goHome} />}

      <main className={showFullScreen ? "page page-full" : "page"}>
        <Routes>
          <Route
            path="/"
            element={
              <HomePage
                puzzleNumber={dailyPuzzle ? String(dailyPuzzle.seed) : null}
                todayLabel={landingDateLabel}
                footerText={landingFooter}
                showLogin={!me}
                onLogin={() => navigate("/account")}
                onStartDaily={() => navigate("/daily")}
              />
            }
          />
          <Route
            path="/auth/oauth-callback"
            element={<OAuthCallbackPage onSuccess={(message) => void onOAuthCallbackSuccess(message)} onError={onOAuthCallbackError} />}
          />
          <Route
            path="/daily"
            element={
              <DailyPage
                puzzle={dailyPuzzle}
                filled={dailyFilled}
                issues={dailyIssues}
                result={dailyResult}
                onFilledChange={setDailyFilled}
                onCheck={() => void onCheckDaily()}
                onReset={() => {
                  if (!dailyPuzzle) {
                    return;
                  }
                  setDailyFilled(initialFilled(dailyPuzzle));
                  setDailyIssues([]);
                  setDailyResult("");
                }}
                hasStarted={dailyHasStarted}
                statusLoading={dailyStatusLoading || meLoading}
                solvedSeconds={dailySolvedSeconds}
                elapsedSeconds={elapsedSeconds}
                onStartTimer={() => void onStartDailyTimer()}
                meEmail={me?.email ?? null}
              />
            }
          />
          <Route
            path="/create"
            element={
              <CreatePage
                createMode={createMode}
                setCreateMode={setCreateMode}
                createUseSize={createUseSize}
                setCreateUseSize={setCreateUseSize}
                createSize={createSize}
                setCreateSize={setCreateSize}
                createRows={createRows}
                setCreateRows={setCreateRows}
                createCols={createCols}
                setCreateCols={setCreateCols}
                createMinArrows={createMinArrows}
                setCreateMinArrows={setCreateMinArrows}
                onGenerateRandom={() => void createRandomPuzzle()}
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
                onApplySandboxSize={applySandboxSize}
                onCreateSandbox={() => void createSandboxPuzzle()}
                latestCreateCode={latestCreateCode}
                onCopyCreateCode={() => void copyCreateCodeToClipboard()}
                puzzle={createPuzzle}
                filled={createFilled}
                issues={createIssues}
                result={createResult}
                onFilledChange={setCreateFilled}
                onCheck={() => void onCheckCreate()}
                onReset={() => {
                  if (!createPuzzle) {
                    return;
                  }
                  setCreateFilled(initialFilled(createPuzzle));
                  setCreateIssues([]);
                  setCreateResult("");
                }}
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
                onFilledChange={setLoadFilled}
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
          <Route
            path="/friends"
            element={
              <FriendsPage
                meEmail={me?.email ?? null}
                today={today}
                friendEmail={friendEmail}
                setFriendEmail={setFriendEmail}
                onAddFriend={() => void onAddFriend()}
                friends={friends}
                leaderboard={leaderboard}
              />
            }
          />
          <Route
            path="/account"
            element={
              <AccountPage
                meEmail={me?.email ?? null}
                stats={stats}
                email={email}
                setEmail={setEmail}
                password={password}
                setPassword={setPassword}
                step={accountStep}
                message={accountMessage}
                busy={accountBusy}
                providers={accountProviders}
                onContinueEmail={() => void onStartEmail()}
                onCreatePassword={() => void onCreatePassword()}
                onLoginPassword={() => void onLogin()}
                onOAuth={(provider) => void onOAuthLogin(provider)}
                onBack={() => resetAccountFlow()}
                onGoLanding={() => navigate("/")}
                onLogout={() => void onLogout()}
              />
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      {toast && <div className={toast.kind === "error" ? "toast toast-error" : "toast toast-success"}>{toast.message}</div>}

      {winModalOpen && (
        <div className="modal-overlay" onClick={() => setWinModalOpen(false)}>
          <div className="win-modal" onClick={(e) => e.stopPropagation()}>
            <h3>🎉 Puzzle Solved!</h3>
            <p>Great work on Evolvle.</p>
            <p>
              Time: <strong>{lastSolveSeconds !== null ? `${Math.floor(lastSolveSeconds / 60).toString().padStart(2, "0")}:${(lastSolveSeconds % 60).toString().padStart(2, "0")}` : "--:--"}</strong>
            </p>
            <button onClick={() => setWinModalOpen(false)}>Continue</button>
          </div>
        </div>
      )}
    </div>
  );
}
