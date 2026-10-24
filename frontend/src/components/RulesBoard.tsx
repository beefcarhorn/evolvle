import { useEffect, useRef } from "react";
import EvolminoBoard from "./EvolminoBoard";
import { RULES_BOARD, type RulesBoardSpec } from "../lib/rulesBoard";

type Props = {
  board?: RulesBoardSpec;
  filledCells?: Set<number>;
  highlightedCells?: Set<number>;
  highlightedArrows?: Set<number>;
};

const NO_CELLS = new Set<number>();
const noop = () => undefined;

/** Display-only board for the rules pages; ignores pointer, keyboard and screen readers. */
export default function RulesBoard({
  board = RULES_BOARD,
  filledCells = NO_CELLS,
  highlightedCells = NO_CELLS,
  highlightedArrows = NO_CELLS,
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
        onChange={noop}
      />
    </div>
  );
}
