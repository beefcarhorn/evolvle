import { useEffect, useRef } from "react";
import EvolminoBoard from "./EvolminoBoard";
import RulesGhostShape from "./RulesGhostShape";
import { RULES_BOARD, type RulesBoardSpec } from "../lib/rulesBoard";
import type { RulesGhost } from "../lib/rulesScripts";

type Props = {
  board?: RulesBoardSpec;
  filledCells?: Set<number>;
  highlightedCells?: Set<number>;
  highlightedArrows?: Set<number>;
  ghost?: RulesGhost;
  ghostLanded?: boolean;
};

const NO_CELLS = new Set<number>();
const noop = () => undefined;

/** Display-only board for the rules pages; ignores pointer, keyboard and screen readers. */
export default function RulesBoard({
  board = RULES_BOARD,
  filledCells = NO_CELLS,
  highlightedCells = NO_CELLS,
  highlightedArrows = NO_CELLS,
  ghost,
  ghostLanded = false,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  // React 18 doesn't know the `inert` prop, so set the attribute directly.
  useEffect(() => {
    hostRef.current?.setAttribute("inert", "");
  }, []);

  return (
    <div className="rules-board" ref={hostRef} aria-hidden="true">
      <EvolminoBoard
        rows={board.rows}
        cols={board.cols}
        givenSquares={board.givenSquares}
        givenShaded={board.givenShaded}
        arrowPaths={board.arrowPaths}
        filledCells={filledCells}
        highlightedCells={highlightedCells}
        highlightedArrows={highlightedArrows}
        disabled
        dimWhenDisabled={false}
        overlay={
          ghost && (
            // Keyed by the copied tiles so a new copy starts fresh while a landing one keeps its element.
            <RulesGhostShape key={ghost.cells.join(",")} ghost={ghost} cols={board.cols} landed={ghostLanded} />
          )
        }
        onChange={noop}
      />
    </div>
  );
}
