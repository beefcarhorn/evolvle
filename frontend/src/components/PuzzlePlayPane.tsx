import { useMemo } from "react";

import EvolminoBoard from "./EvolminoBoard";
import { collectIssueArrows } from "../lib/appUtils";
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

type Props = {
  title: string;
  puzzle: PuzzlePayload | null;
  filled: Set<number>;
  issues: ValidationIssue[];
  result: string;
  onFilledChange: (next: Set<number>) => void;
  onCheck: () => void;
  onReset: () => void;
  className?: string;
  metaClassName?: string;
  showMeta?: boolean;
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
  className,
  metaClassName,
  showMeta = true,
}: Props) {
  const givenSquares = useMemo(() => asSet(puzzle?.givenSquares ?? []), [puzzle]);
  const givenShaded = useMemo(() => asSet(puzzle?.givenShaded ?? []), [puzzle]);
  const highlightedCells = useMemo(() => collectIssueCells(issues), [issues]);
  const highlightedArrows = useMemo(() => collectIssueArrows(issues), [issues]);

  if (!puzzle) {
    return (
      <section className="feature-play-card">
        <h2>{title}</h2>
        <p className="meta-line">No puzzle loaded yet.</p>
      </section>
    );
  }

  return (
    <section className={["feature-play-card", "daily-play", className].filter(Boolean).join(" ")}>
      <h2>{title}</h2>
      {showMeta && (
        <p className={["meta-line", metaClassName].filter(Boolean).join(" ")}>
          Puzzle: <code>{puzzle.puzzleId}</code> · {puzzle.rows}×{puzzle.cols}
        </p>
      )}
      <EvolminoBoard
        rows={puzzle.rows}
        cols={puzzle.cols}
        givenSquares={givenSquares}
        givenShaded={givenShaded}
        arrowPaths={puzzle.arrowPaths}
        filledCells={filled}
        highlightedCells={highlightedCells}
        highlightedArrows={highlightedArrows}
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
