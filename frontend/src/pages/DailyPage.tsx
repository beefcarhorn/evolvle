import { useMemo } from "react";

import BlockLoader from "../components/BlockLoader";
import EvolminoBoard from "../components/EvolminoBoard";
import { collectIssueArrows } from "../lib/appUtils";
import type { DailyChallengePayload, ValidationIssue } from "../lib/types";
import { formatDurationAdaptive } from "../lib/time";

function asSet(values: number[]): Set<number> {
  return new Set(values);
}

function collectIssueCells(issues: ValidationIssue[]): Set<number> {
  const out = new Set<number>();
  for (const issue of issues) {
    for (const c of issue.cells) {
      out.add(c);
    }
  }
  return out;
}

type Props = {
  challenge: DailyChallengePayload | null;
  /** Today's challenge is still being fetched. */
  loading: boolean;
  /** Check or Give Up is waiting on the server. */
  actionBusy: boolean;
  unavailableMessage?: string;
  activeStageIndex: number;
  filled: Set<number>;
  issues: ValidationIssue[];
  result: string;
  stageSolveSeconds: Array<number | "gave_up" | null>;
  totalElapsedSeconds: number;
  totalSolvedSeconds: number | null;
  challengeFinished: boolean;
  hasStarted: boolean;
  statusLoading: boolean;
  transitionDirection: "left" | "right" | null;
  onFilledChange: (next: Set<number>) => void;
  onCheck: () => void;
  onGiveUp: () => void;
  onReset: () => void;
  onStartTimer: () => void;
  onSelectStage: (index: number) => void;
  onShareResult: () => void;
  shareBusy: boolean;
  nextDailyCountdownSeconds: number;
};

export default function DailyPage(props: Props) {
  const stage = props.challenge?.stages[props.activeStageIndex] ?? null;

  const givenSquares = useMemo(() => asSet(stage?.givenSquares ?? []), [stage]);
  const givenShaded = useMemo(() => asSet(stage?.givenShaded ?? []), [stage]);
  const highlightedCells = useMemo(() => collectIssueCells(props.issues), [props.issues]);
  const highlightedArrows = useMemo(() => collectIssueArrows(props.issues), [props.issues]);

  const allSolved = props.totalSolvedSeconds !== null;
  const showNextDailyCountdown = allSolved;
  const challengeFinishedWithGiveUp = props.challengeFinished && !allSolved;
  const boardLocked = props.statusLoading || (!props.hasStarted && !allSolved) || stage === null;
  const canShowDailyActions = props.hasStarted && !props.challengeFinished && stage !== null && props.stageSolveSeconds[props.activeStageIndex] === null;

  if (props.loading && !props.challenge) {
    // Same layout as the unstarted challenge, so the real one drops in without a jump.
    return (
      <section className="daily-page-shell daily-play-wrap daily-play-wrap-single">
        <h1 className="daily-page-title daily-page-title-spacer" aria-label="Daily Challenge"> </h1>
        <section className="daily-play daily-play-plain" aria-busy="true">
          <div className="daily-stage-nav">
            <div className="daily-stage-pills">
              {[0, 1, 2].map((index) => (
                <span key={index} className="daily-stage-pill daily-stage-pill-skeleton" />
              ))}
            </div>
          </div>

          <div className="timer-row timer-row-readonly">
            <span className="timer-label">Total Time</span>
            <span className="timer-value">--:--</span>
          </div>

          <div className="daily-board-shell daily-board-shell-locked daily-board-shell-loading">
            <div className="daily-board-overlay" role="status" aria-live="polite">
              <BlockLoader />
              <h3>Loading Today's Puzzle</h3>
              <p className="meta-line">Fetching the daily boards...</p>
            </div>
          </div>
        </section>
      </section>
    );
  }

  if (!props.challenge || !stage) {
    return (
      <>
        <section className="feature-page-shell">
          <div className="feature-card tab-panel">
            <h2>Daily Puzzle</h2>
            <p className="meta-line">{props.unavailableMessage || "Daily challenge unavailable."}</p>
          </div>
        </section>
        {showNextDailyCountdown && (
          <div className="next-daily-countdown" role="status" aria-live="polite">
            <span className="next-daily-label">Next daily in:</span>
            <span className="timer-value">{formatDurationAdaptive(Math.max(0, props.nextDailyCountdownSeconds))}</span>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <section className="daily-page-shell daily-play-wrap daily-play-wrap-single">
        <h1 className="daily-page-title daily-page-title-spacer" aria-label="Daily Challenge"> </h1>
        <section className={props.hasStarted && !allSolved ? "daily-play daily-play-plain daily-focus-mode" : "daily-play daily-play-plain"}>
          {allSolved && (
            <div className="daily-solved-banner" role="status" aria-live="polite">
              <strong>🎉 Daily Complete!</strong>
              <span>{formatDurationAdaptive(props.totalSolvedSeconds ?? 0)}</span>
            </div>
          )}

          {challengeFinishedWithGiveUp && (
            <div className="daily-solved-banner" role="status" aria-live="polite">
              <strong>Daily Ended</strong>
              <span>At least one board marked X</span>
            </div>
          )}

          <div
            className="daily-stage-nav"
            aria-label="Daily challenge stages"
          >
            <div className="daily-stage-pills">
              {props.challenge.stages.map((entry, index) => {
                const isActive = index === props.activeStageIndex;
                const outcome = props.stageSolveSeconds[index];
                const solved = typeof outcome === "number";
                const gaveUp = outcome === "gave_up";
                const unlocked = index === 0 || props.stageSolveSeconds.slice(0, index).every((value) => typeof value === "number");
                const label = entry.stageLabel || `${entry.rows}×${entry.cols}`;
                const className = [
                  "daily-stage-pill",
                  isActive ? "daily-stage-pill-active" : "",
                  solved ? "daily-stage-pill-solved" : "",
                  gaveUp ? "daily-stage-pill-gave-up" : "",
                  !unlocked ? "daily-stage-pill-locked" : "",
                ]
                  .filter(Boolean)
                  .join(" ");

                return (
                  <button
                    key={entry.puzzleId}
                    type="button"
                    className={className}
                    onClick={() => props.onSelectStage(index)}
                    disabled={!unlocked}
                    aria-label={unlocked ? label : `${label} locked`}
                  >
                    <span>{label}</span>
                    {solved ? (
                      <small>{formatDurationAdaptive(outcome)}</small>
                    ) : gaveUp ? (
                      <small>X</small>
                    ) : unlocked ? (
                      <small>--:--</small>
                    ) : (
                      <small className="daily-stage-pill-lock" title="Locked" aria-label="Locked">
                        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                          <path d="M17 8h-1V6a4 4 0 1 0-8 0v2H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2Zm-6 7.73V17a1 1 0 1 0 2 0v-1.27a2 2 0 1 0-2 0ZM10 8V6a2 2 0 1 1 4 0v2h-4Z" />
                        </svg>
                      </small>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="timer-row timer-row-readonly">
            <span className="timer-label">Total Time</span>
            <span className="timer-value">{formatDurationAdaptive(props.totalElapsedSeconds)}</span>
          </div>

          <div className={boardLocked ? "daily-board-shell daily-board-shell-locked" : "daily-board-shell"}>
            {props.statusLoading && (
              <div className="daily-board-overlay">
                <h3>Syncing Progress</h3>
                <p className="meta-line">Restoring your daily challenge state...</p>
              </div>
            )}

            {!props.statusLoading && !props.hasStarted && !allSolved && (
              <div className="daily-board-overlay">
                <h3>Start Daily Challenge</h3>
                <p className="meta-line">Solve 6×6, 8×8, then 10×10.</p>
                <button onClick={props.onStartTimer}>Start Challenge</button>
              </div>
            )}

            <div className={boardLocked ? "daily-board-content daily-board-content-hidden" : "daily-board-content"}>
              <div
                className={[
                  "daily-stage-board-frame",
                  props.transitionDirection === "left" ? "daily-stage-board-slide-left" : "",
                  props.transitionDirection === "right" ? "daily-stage-board-slide-right" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                key={stage.puzzleId}
              >
                <EvolminoBoard
                  rows={stage.rows}
                  cols={stage.cols}
                  givenSquares={givenSquares}
                  givenShaded={givenShaded}
                  arrowPaths={stage.arrowPaths}
                  filledCells={props.filled}
                  highlightedCells={highlightedCells}
                  highlightedArrows={highlightedArrows}
                  disabled={props.statusLoading || !props.hasStarted || props.challengeFinished || props.stageSolveSeconds[props.activeStageIndex] !== null}
                  dimWhenDisabled={false}
                  onChange={props.onFilledChange}
                />
              </div>
            </div>
          </div>

          {canShowDailyActions && (
            <div className="actions actions-centered daily-focus-actions">
              <button
                onClick={props.onCheck}
                disabled={props.statusLoading || props.actionBusy}
                className={props.actionBusy ? "btn-busy" : undefined}
              >
                {props.actionBusy && <BlockLoader size="sm" />}
                Check Solution
              </button>
              <button onClick={props.onReset} disabled={props.statusLoading || props.actionBusy}>Reset</button>
              <button onClick={props.onGiveUp} disabled={props.statusLoading || props.actionBusy}>Give Up</button>
            </div>
          )}

          {props.challengeFinished && (
            <div className="actions actions-centered daily-focus-actions">
              <button onClick={props.onShareResult} disabled={props.shareBusy || props.statusLoading}>
                {props.shareBusy ? "Sharing..." : "Share Result"}
              </button>
            </div>
          )}

          {props.result && <div className="result">{props.result}</div>}
          {!!props.issues.length && (
            <ul className="validation-errors">
              {props.issues.map((issue, i) => (
                <li key={`${issue.code}-${i}`}>{issue.message}</li>
              ))}
            </ul>
          )}
        </section>
      </section>
      {showNextDailyCountdown && (
        <div className="next-daily-countdown" role="status" aria-live="polite">
          <span className="next-daily-label">Next daily in:</span>
          <span className="timer-value">{formatDurationAdaptive(Math.max(0, props.nextDailyCountdownSeconds))}</span>
        </div>
      )}
    </>
  );
}
