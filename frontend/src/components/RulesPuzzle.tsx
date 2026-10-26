import { useMemo } from "react";
import EvolminoBoard from "./EvolminoBoard";
import { collectIssueArrows } from "../lib/appUtils";
import { validateRuleGroups, type RuleGroup } from "../lib/boardValidation";
import type { RulesBoardSpec } from "../lib/rulesBoard";

type Props = {
  board: RulesBoardSpec;
  /** Only these rules are checked; the rest are ignored until their page. */
  rules: RuleGroup[];
  /** Blue (player) tiles. */
  filled: Set<number>;
  onFilledChange: (next: Set<number>) => void;
};

/** True when the blue tiles plus the board's gray tiles pass every rule in `rules`. */
export function isRulesPuzzleSolved(board: RulesBoardSpec, rules: RuleGroup[], filled: Set<number>): boolean {
  return rulesPuzzleIssues(board, rules, filled).length === 0;
}

function rulesPuzzleIssues(board: RulesBoardSpec, rules: RuleGroup[], filled: Set<number>) {
  return validateRuleGroups(
    {
      rows: board.rows,
      cols: board.cols,
      givenSquares: Array.from(board.givenSquares),
      givenShaded: Array.from(board.givenShaded),
      arrowPaths: board.arrowPaths,
    },
    new Set([...board.givenSquares, ...filled]),
    rules,
  );
}

/** Playable practice board for the rules pages; rule breaks are drawn red as the player draws. */
export default function RulesPuzzle({ board, rules, filled, onFilledChange }: Props) {
  const issues = useMemo(() => rulesPuzzleIssues(board, rules, filled), [board, rules, filled]);
  const highlightedCells = useMemo(() => new Set(issues.flatMap((issue) => issue.cells)), [issues]);
  const highlightedArrows = useMemo(() => collectIssueArrows(issues), [issues]);
  const solved = issues.length === 0;

  return (
    <div className="rules-puzzle">
      <div className="rules-board rules-board-playable">
        <EvolminoBoard
          rows={board.rows}
          cols={board.cols}
          givenSquares={board.givenSquares}
          givenShaded={board.givenShaded}
          arrowPaths={board.arrowPaths}
          filledCells={filled}
          highlightedCells={highlightedCells}
          highlightedArrows={highlightedArrows}
          onChange={onFilledChange}
        />
      </div>
      <div className="rules-puzzle-status">
        <p className={solved ? "rules-puzzle-message rules-puzzle-solved" : "rules-puzzle-message"} aria-live="polite">
          {solved ? "Solved! Take a look, then continue." : "Tap or drag to place blue tiles. Red means a rule is broken."}
        </p>
        <button
          type="button"
          className="rules-pager-secondary rules-puzzle-reset"
          onClick={() => onFilledChange(new Set())}
          disabled={filled.size === 0}
        >
          Reset
        </button>
      </div>
    </div>
  );
}
