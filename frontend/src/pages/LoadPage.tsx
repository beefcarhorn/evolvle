import BlockLoader from "../components/BlockLoader";
import PuzzlePlayPane from "../components/PuzzlePlayPane";
import type { PuzzlePayload, ValidationIssue } from "../lib/types";

type Props = {
  shareCode: string;
  setShareCode: (next: string) => void;
  onLoadByCode: () => void;
  /** A code is being fetched. */
  busy: boolean;
  puzzle: PuzzlePayload | null;
  filled: Set<number>;
  issues: ValidationIssue[];
  result: string;
  onFilledChange: (next: Set<number>) => void;
  onCheck: () => void;
  onReset: () => void;
};

export default function LoadPage(props: Props) {
  return (
    <section className="feature-page-shell">
      <div className="feature-card tab-panel">
        <h2>Load Puzzle</h2>
        <div className="row">
          <input placeholder="puzzle code" value={props.shareCode} onChange={(e) => props.setShareCode(e.target.value)} />
          <button onClick={props.onLoadByCode} disabled={props.busy} className={props.busy ? "btn-busy" : undefined}>
            {props.busy && <BlockLoader size="sm" />}
            {props.busy ? "Loading..." : "Load"}
          </button>
        </div>
        {props.busy && !props.puzzle && (
          <div className="load-pending" role="status" aria-live="polite">
            <BlockLoader />
            <span>Loading puzzle...</span>
          </div>
        )}
        {props.puzzle && (
          <PuzzlePlayPane
            title="Loaded Puzzle"
            className={props.busy ? "load-play-pane load-play-pane-pending" : "load-play-pane"}
            showMeta={false}
            puzzle={props.puzzle}
            filled={props.filled}
            issues={props.issues}
            result={props.result}
            onFilledChange={props.onFilledChange}
            onCheck={props.onCheck}
            onReset={props.onReset}
          />
        )}
      </div>
    </section>
  );
}
