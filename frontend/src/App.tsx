import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import AppNav from "./components/AppNav";
import type { Toast } from "./lib/appTypes";
import { formatIsoDateInEastern, puzzleNumberForDate, tabFromPath, todayEasternIso } from "./lib/appUtils";
import { formatDurationAdaptive } from "./lib/time";
import { RULES_SEEN_KEY } from "./lib/storage";
import { TAB_PATHS, type NavTab } from "./lib/view";
import { useCreateFlow } from "./hooks/useCreateFlow";
import { useDailyFlow } from "./hooks/useDailyFlow";
import { useLoadFlow } from "./hooks/useLoadFlow";
import CreatePage from "./pages/CreatePage";
import DailyPage from "./pages/DailyPage";
import HomePage from "./pages/HomePage";
import LoadPage from "./pages/LoadPage";

const today = todayEasternIso();

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [busyMessage, setBusyMessage] = useState("Preparing daily challenge...");
  const [toast, setToast] = useState<Toast | null>(null);
  const [toastQueue, setToastQueue] = useState<Toast[]>([]);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);

  const showError = (message: string) => {
    console.error(message);
  };

  const showSuccess = (message: string) => {
    setToastQueue((prev) => [...prev, { kind: "success", message }]);
  };

  const pushErrorToast = (message: string) => {
    setToastQueue((prev) => [...prev, { kind: "error", message }]);
  };

  const createFlow = useCreateFlow({
    pathname: location.pathname,
    setLoading,
    setBusyMessage,
    showError,
    showSuccess,
  });

  const dailyFlow = useDailyFlow({
    setLoading,
    setBusyMessage,
    showError,
    showSuccess,
  });

  const loadFlow = useLoadFlow({
    pathname: location.pathname,
    search: location.search,
    navigate,
    setLoading,
    setBusyMessage,
    showError,
    showSuccess,
    pushErrorToast,
  });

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
    if (location.pathname !== "/daily" || !dailyFlow.dailyChallenge?.stages.length) {
      return;
    }
    if (localStorage.getItem(RULES_SEEN_KEY) === "1") {
      return;
    }
    setRulesModalOpen(true);
  }, [location.pathname, dailyFlow.dailyChallenge?.challengeId]);

  function goToTab(tab: NavTab) {
    navigate(TAB_PATHS[tab]);
  }

  function goHome() {
    navigate("/");
  }

  function closeRulesModal() {
    localStorage.setItem(RULES_SEEN_KEY, "1");
    setRulesModalOpen(false);
  }

  const activeTab = tabFromPath(location.pathname);
  const landingDateLabel = formatIsoDateInEastern(today, "long");
  const landingPuzzleNumber = puzzleNumberForDate(today);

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
                puzzleNumber={landingPuzzleNumber !== null ? String(landingPuzzleNumber) : null}
                todayLabel={landingDateLabel}
                onStartDaily={() => navigate("/daily")}
              />
            }
          />
          <Route
            path="/daily"
            element={
              <DailyPage
                challenge={dailyFlow.dailyChallenge}
                unavailableMessage={dailyFlow.dailyUnavailableMessage}
                activeStageIndex={dailyFlow.dailyActiveStageIndex}
                filled={dailyFlow.dailyFilled}
                issues={dailyFlow.dailyIssues}
                result={dailyFlow.dailyResult}
                stageSolveSeconds={dailyFlow.dailyStageSolveSeconds}
                totalElapsedSeconds={dailyFlow.totalElapsedSeconds}
                totalSolvedSeconds={dailyFlow.dailySolvedSeconds}
                challengeFinished={dailyFlow.dailyChallengeFinished}
                transitionDirection={dailyFlow.dailyTransitionDirection}
                onFilledChange={dailyFlow.setActiveDailyFilled}
                onCheck={() => void dailyFlow.onCheckDaily()}
                onGiveUp={() => void dailyFlow.onGiveUpDaily()}
                onReset={dailyFlow.onResetDaily}
                hasStarted={dailyFlow.dailyHasStarted}
                statusLoading={dailyFlow.dailyStatusLoading}
                onStartTimer={() => void dailyFlow.onStartDailyTimer()}
                onSelectStage={(index) => dailyFlow.transitionToStage(index, index < dailyFlow.dailyActiveStageIndex ? "right" : "left")}
                onShareResult={() => void dailyFlow.onShareDailyResult()}
                shareBusy={dailyFlow.shareResultBusy}
                nextDailyCountdownSeconds={dailyFlow.nextDailyCountdownSeconds}
              />
            }
          />
          <Route
            path="/create"
            element={
              <CreatePage
                sandboxRows={createFlow.sandboxRows}
                sandboxRowsValue={createFlow.sandboxRowsValue}
                setSandboxRows={createFlow.updateSandboxRows}
                onSandboxRowsBlur={createFlow.normalizeSandboxRowsInput}
                sandboxRowsError={createFlow.sandboxRowsError}
                sandboxCols={createFlow.sandboxCols}
                sandboxColsValue={createFlow.sandboxColsValue}
                setSandboxCols={createFlow.updateSandboxCols}
                onSandboxColsBlur={createFlow.normalizeSandboxColsInput}
                sandboxColsError={createFlow.sandboxColsError}
                sandboxTool={createFlow.sandboxTool}
                setSandboxTool={createFlow.setSandboxTool}
                sandboxBlocks={createFlow.sandboxBlocks}
                setSandboxBlocks={createFlow.setSandboxBlocks}
                sandboxDraftBlocks={createFlow.sandboxDraftBlocks}
                setSandboxDraftBlocks={createFlow.setSandboxDraftBlocks}
                sandboxShaded={createFlow.sandboxShaded}
                setSandboxShaded={createFlow.setSandboxShaded}
                sandboxArrows={createFlow.sandboxArrows}
                setSandboxArrows={createFlow.setSandboxArrows}
                sandboxIssues={createFlow.sandboxIssues}
                sandboxResult={createFlow.sandboxResult}
                onCreateSandbox={() => void createFlow.createSandboxPuzzle()}
                onCheckSolution={createFlow.checkSandboxSolution}
                latestCreateCode={createFlow.latestCreateCode}
                onCopyCreateCode={() => void createFlow.copyCreateCodeToClipboard()}
                onCopyCreateLink={() => void createFlow.copyCreateLinkToClipboard()}
                onSandboxCommit={createFlow.commitSandboxSnapshot}
              />
            }
          />
          <Route
            path="/load"
            element={
              <LoadPage
                shareCode={loadFlow.shareCode}
                setShareCode={loadFlow.setShareCode}
                onLoadByCode={() => void loadFlow.loadByCode()}
                puzzle={loadFlow.loadPuzzle}
                filled={loadFlow.loadFilled}
                issues={loadFlow.loadIssues}
                result={loadFlow.loadResult}
                onFilledChange={loadFlow.setLoadFilledWithFeedbackClear}
                onCheck={() => void loadFlow.onCheckLoad()}
                onReset={loadFlow.onResetLoad}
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

      {dailyFlow.winModalOpen && (
        <div className="modal-overlay" onClick={() => dailyFlow.setWinModalOpen(false)}>
          <div className="win-modal" onClick={(event) => event.stopPropagation()}>
            <h3>🎉 Daily Challenge Solved!</h3>
            <p>Great work across all three boards.</p>
            <p>
              Total Time: <strong>{dailyFlow.lastSolveSeconds !== null ? formatDurationAdaptive(dailyFlow.lastSolveSeconds) : "--:--"}</strong>
            </p>
            <p>
              Your Time: <strong>{dailyFlow.lastSolveSeconds !== null ? formatDurationAdaptive(dailyFlow.lastSolveSeconds) : "--:--"}</strong>
            </p>
            <div className="actions actions-centered">
              <button onClick={() => void dailyFlow.onShareDailyResult()} disabled={dailyFlow.shareResultBusy || dailyFlow.lastSolveSeconds === null}>
                {dailyFlow.shareResultBusy ? "Sharing..." : "Share Result"}
              </button>
              <button onClick={() => dailyFlow.setWinModalOpen(false)}>Continue</button>
            </div>
          </div>
        </div>
      )}

      {dailyFlow.giveUpConfirmOpen && (
        <div className="modal-overlay" onClick={() => dailyFlow.setGiveUpConfirmOpen(false)}>
          <div className="confirm-modal" onClick={(event) => event.stopPropagation()}>
            <h3>Give Up?</h3>
            <p>Are you sure you want to give up on this board?</p>
            <div className="actions actions-centered confirm-actions">
              <button onClick={() => dailyFlow.setGiveUpConfirmOpen(false)}>No</button>
              <button onClick={() => void dailyFlow.onConfirmGiveUpDaily()}>Yes</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
