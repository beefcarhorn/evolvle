import { useEffect, useMemo, useState } from "react";

import EvolminoBoard from "../components/EvolminoBoard";
import type { PuzzlePayload, ValidationIssue } from "../lib/types";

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

function rulesSeenKey(meEmail: string | null): string | null {
  if (!meEmail) {
    return null;
  }
  return `evolvle_rules_seen_${meEmail.toLowerCase()}`;
}

type Props = {
  puzzle: PuzzlePayload | null;
  filled: Set<number>;
  issues: ValidationIssue[];
  result: string;
  onFilledChange: (next: Set<number>) => void;
  onCheck: () => void;
  onReset: () => void;
  hasStarted: boolean;
  statusLoading: boolean;
  solvedSeconds: number | null;
  elapsedSeconds: number;
  onStartTimer: () => void;
  meEmail: string | null;
};

export default function DailyPage(props: Props) {
  const [rulesOpen, setRulesOpen] = useState(true);
  const givenSquares = useMemo(() => asSet(props.puzzle?.givenSquares ?? []), [props.puzzle]);
  const givenShaded = useMemo(() => asSet(props.puzzle?.givenShaded ?? []), [props.puzzle]);
  const highlightedCells = useMemo(() => collectIssueCells(props.issues), [props.issues]);

  function closeRules() {
    const key = rulesSeenKey(props.meEmail);
    if (key) {
      localStorage.setItem(key, "1");
    }
    setRulesOpen(false);
  }

  function openRules() {
    setRulesOpen(true);
  }

  useEffect(() => {
    const key = rulesSeenKey(props.meEmail);
    if (key && localStorage.getItem(key) === "1") {
      setRulesOpen(false);
      return;
    }
    setRulesOpen(true);
  }, [props.puzzle?.puzzleId, props.meEmail]);

  if (!props.puzzle) {
    return (
      <section className="daily-play-wrap daily-play-wrap-single">
        <section className="panel daily-play">
          <h2>Daily Challenge</h2>
          <p className="meta-line">Failed to load the daily puzzle.</p>
        </section>
      </section>
    );
  }

  return (
    <section className="daily-play-wrap daily-play-wrap-single">
      <section className="panel daily-play">
        <h2>Daily Challenge</h2>
        <p className="meta-line">
          Puzzle: <code>{props.puzzle.puzzleId}</code> · {props.puzzle.rows}×{props.puzzle.cols}
        </p>

        <div className="timer-row timer-row-readonly">
          <span className="timer-label">Timer</span>
          <span className="timer-value">{formatSeconds(props.solvedSeconds ?? props.elapsedSeconds)}</span>
          <button className="rules-toggle-btn" onClick={openRules}>Rules</button>
        </div>

        <div className="daily-board-shell">
          {props.statusLoading && (
            <div className="daily-board-overlay">
              <h3>Loading Daily Progress</h3>
              <p className="meta-line">Checking your timer and solve state...</p>
            </div>
          )}

          {!props.statusLoading && !props.hasStarted && !props.solvedSeconds && (
            <div className="daily-board-overlay">
              <h3>Start Daily Puzzle</h3>
              <p className="meta-line">Start the timer to begin solving.</p>
              <button onClick={props.onStartTimer}>Start Puzzle</button>
            </div>
          )}

          {!props.statusLoading && props.solvedSeconds !== null && (
            <div className="daily-board-overlay daily-board-overlay-solved">
              <h3>Already Solved</h3>
              <p className="meta-line">Best time: {formatSeconds(props.solvedSeconds)}</p>
            </div>
          )}

          <EvolminoBoard
            rows={props.puzzle.rows}
            cols={props.puzzle.cols}
            givenSquares={givenSquares}
            givenShaded={givenShaded}
            arrowPaths={props.puzzle.arrowPaths}
            filledCells={props.filled}
            highlightedCells={highlightedCells}
            disabled={props.statusLoading || !props.hasStarted || props.solvedSeconds !== null}
            onChange={props.onFilledChange}
          />
        </div>

        <div className="actions actions-centered">
          <button onClick={props.onCheck} disabled={props.statusLoading || !props.hasStarted || props.solvedSeconds !== null}>Check Answer</button>
          <button onClick={props.onReset} disabled={props.statusLoading || !props.hasStarted || props.solvedSeconds !== null}>Reset</button>
        </div>
        {props.result && <div className="result">{props.result}</div>}
        {!!props.issues.length && (
          <ul className="validation-errors">
            {props.issues.map((issue, i) => (
              <li key={`${issue.code}-${i}`}>{issue.message}</li>
            ))}
          </ul>
        )}
      </section>

      {rulesOpen && (
        <div className="modal-overlay" onClick={closeRules}>
          <div className="rules-modal" onClick={(event) => event.stopPropagation()}>
            <h3>How to Play Evolmino</h3>

            <div className="rule-example">
              <div className="rule-diagram rule-diagram-anchor">
                <span className="rule-cell rule-cell-filled" />
                <span className="rule-arrow rule-arrow-long" />
                <span className="rule-cell rule-cell-filled rule-cell-dotted" />
              </div>
              <p>Each polyomino must touch exactly one arrow anchor.</p>
            </div>

            <div className="rule-example">
              <div className="rule-diagram rule-diagram-grow">
                <span className="rule-cell rule-cell-filled" />
                <span className="rule-cell rule-cell-filled" />
                <span className="rule-arrow" />
                <span className="rule-cell rule-cell-filled" />
                <span className="rule-cell rule-cell-filled" />
                <span className="rule-cell rule-cell-dotted" />
              </div>
              <p>Along an arrow, the next polyomino is the previous shape plus one cell.</p>
            </div>

            <div className="rule-example">
              <div className="rule-diagram rule-diagram-count">
                <span className="rule-cell rule-cell-filled" />
                <span className="rule-arrow" />
                <span className="rule-cell rule-cell-filled" />
                <span className="rule-cell rule-cell-filled" />
              </div>
              <p>Every arrow must have at least two polyominoes touching it.</p>
            </div>

            <div className="rule-example">
              <div className="rule-diagram rule-diagram-clue">
                <span className="rule-cell rule-cell-filled" />
                <span className="rule-cell rule-cell-shaded" />
              </div>
              <p>Filled clues stay filled. Shaded clues stay empty.</p>
            </div>

            <button onClick={closeRules}>Got it</button>
          </div>
        </div>
      )}
    </section>
  );
}
