import { useMemo } from "react";

import EvolminoBoard from "./EvolminoBoard";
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

type Props = {
  title: string;
  puzzle: PuzzlePayload | null;
  filled: Set<number>;
  issues: ValidationIssue[];
  result: string;
  onFilledChange: (next: Set<number>) => void;
  onCheck: () => void;
  onReset: () => void;
  timer?: {
    startedAtMs: number | null;
    elapsedSeconds: number;
    locked: boolean;
    onStart: () => void;
  };
};

export default function PuzzlePlayPane({
  title,
  puzzle,
  filled,
  issues,
  result,
  onFilledChange,
  onCheck,
  onReset,
  timer,
}: Props) {
  const givenSquares = useMemo(() => asSet(puzzle?.givenSquares ?? []), [puzzle]);
  const givenShaded = useMemo(() => asSet(puzzle?.givenShaded ?? []), [puzzle]);
  const highlightedCells = useMemo(() => collectIssueCells(issues), [issues]);

  if (!puzzle) {
    return (
      <section className="panel">
        <h2>{title}</h2>
        <p className="meta-line">No puzzle loaded yet.</p>
      </section>
    );
  }

  return (
    <section className="panel daily-play">
      <h2>{title}</h2>
      <p className="meta-line">
        Puzzle: <code>{puzzle.puzzleId}</code> · {puzzle.rows}×{puzzle.cols}
      </p>
      {timer && (
        <div className="timer-row">
          <button onClick={timer.onStart} disabled={timer.locked}>
            {timer.startedAtMs === null ? "Start Timer" : timer.locked ? "Timer Running" : "Restart Timer"}
          </button>
          <span className="timer-value">{formatSeconds(timer.elapsedSeconds)}</span>
        </div>
      )}
      <EvolminoBoard
        rows={puzzle.rows}
        cols={puzzle.cols}
        givenSquares={givenSquares}
        givenShaded={givenShaded}
        arrowPaths={puzzle.arrowPaths}
        filledCells={filled}
        highlightedCells={highlightedCells}
        onChange={onFilledChange}
      />
      <div className="actions actions-centered">
        <button onClick={onCheck}>Check Answer</button>
        <button onClick={onReset}>Reset</button>
      </div>
      {result && <div className="result">{result}</div>}
      {!!issues.length && (
        <ul className="validation-errors">
          {issues.map((issue, i) => (
            <li key={`${issue.code}-${i}`}>{issue.message}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
