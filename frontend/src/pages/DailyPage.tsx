import { useMemo } from "react";

import EvolminoBoard from "../components/EvolminoBoard";
import type { DailyChallengePayload, ValidationIssue } from "../lib/types";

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

function formatSeconds(total: number): string {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

type Props = {
  challenge: DailyChallengePayload | null;
  activeStageIndex: number;
  filled: Set<number>;
  issues: ValidationIssue[];
  result: string;
  stageSolveSeconds: Array<number | null>;
  totalElapsedSeconds: number;
  totalSolvedSeconds: number | null;
  hasStarted: boolean;
  statusLoading: boolean;
  transitionDirection: "left" | "right" | null;
  onFilledChange: (next: Set<number>) => void;
  onCheck: () => void;
  onReset: () => void;
  onStartTimer: () => void;
  onPrevStage: () => void;
  onNextStage: () => void;
  onSelectStage: (index: number) => void;
  onShareResult: () => void;
  shareBusy: boolean;
};

export default function DailyPage(props: Props) {
  const stageCount = props.challenge?.stages.length ?? 0;
  const stage = props.challenge?.stages[props.activeStageIndex] ?? null;

  const givenSquares = useMemo(() => asSet(stage?.givenSquares ?? []), [stage]);
  const givenShaded = useMemo(() => asSet(stage?.givenShaded ?? []), [stage]);
  const highlightedCells = useMemo(() => collectIssueCells(props.issues), [props.issues]);

  const allSolved = props.totalSolvedSeconds !== null;
  const boardLocked = props.statusLoading || (!props.hasStarted && !allSolved) || stage === null;
  const canShowDailyActions = props.hasStarted && !allSolved && stage !== null && props.stageSolveSeconds[props.activeStageIndex] === null;

  if (!props.challenge || !stage) {
    return (
      <section className="daily-page-shell daily-play-wrap daily-play-wrap-single">
        <h1 className="daily-page-title">Daily Challenge</h1>
        <section className="daily-play daily-play-plain">
          <p className="meta-line">Daily challenge unavailable.</p>
        </section>
      </section>
    );
  }

  return (
    <section className="daily-page-shell daily-play-wrap daily-play-wrap-single">
      <h1 className="daily-page-title">Daily Challenge</h1>
      <section className={props.hasStarted && !allSolved ? "daily-play daily-play-plain daily-focus-mode" : "daily-play daily-play-plain"}>
        {allSolved && (
          <div className="daily-solved-banner" role="status" aria-live="polite">
            <strong>🎉 Daily Complete!</strong>
            <span>{formatSeconds(props.totalSolvedSeconds ?? 0)}</span>
          </div>
        )}

        <div className="daily-stage-nav" aria-label="Daily challenge stages">
          <button
            type="button"
            className="daily-stage-arrow"
            onClick={props.onPrevStage}
            disabled={props.activeStageIndex <= 0}
            aria-label="Previous stage"
          >
            ←
          </button>

          <div className="daily-stage-pills">
            {props.challenge.stages.map((entry, index) => {
              const isActive = index === props.activeStageIndex;
              const solvedSeconds = props.stageSolveSeconds[index];
              const solved = solvedSeconds !== null;
              const label = entry.stageLabel || `${entry.rows}×${entry.cols}`;
              const className = [
                "daily-stage-pill",
                isActive ? "daily-stage-pill-active" : "",
                solved ? "daily-stage-pill-solved" : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <button key={entry.puzzleId} type="button" className={className} onClick={() => props.onSelectStage(index)}>
                  <span>{label}</span>
                  <small>{solved ? formatSeconds(solvedSeconds) : "--:--"}</small>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            className="daily-stage-arrow"
            onClick={props.onNextStage}
            disabled={props.activeStageIndex >= stageCount - 1}
            aria-label="Next stage"
          >
            →
          </button>
        </div>

        <div className="timer-row timer-row-readonly">
          <span className="timer-label">Total Time</span>
          <span className="timer-value">{formatSeconds(props.totalSolvedSeconds ?? props.totalElapsedSeconds)}</span>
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
                disabled={props.statusLoading || !props.hasStarted || allSolved || props.stageSolveSeconds[props.activeStageIndex] !== null}
                dimWhenDisabled={false}
                onChange={props.onFilledChange}
              />
            </div>
          </div>
        </div>

        {canShowDailyActions && (
          <div className="actions actions-centered daily-focus-actions">
            <button onClick={props.onCheck} disabled={props.statusLoading}>Check Solution</button>
            <button onClick={props.onReset} disabled={props.statusLoading}>Reset</button>
          </div>
        )}

        {allSolved && (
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
  );
}
