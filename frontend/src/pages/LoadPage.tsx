import PuzzlePlayPane from "../components/PuzzlePlayPane";
import type { PuzzlePayload, ValidationIssue } from "../lib/types";

type Props = {
  shareCode: string;
  setShareCode: (next: string) => void;
  onLoadByCode: () => void;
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
          <button onClick={props.onLoadByCode}>Load</button>
        </div>
        <p className="meta-line">Tip: share links like <code>/load?code=...</code> auto-load this page.</p>
        {props.puzzle && (
          <PuzzlePlayPane
            title="Loaded Puzzle"
            className="load-play-pane"
            metaClassName="load-play-meta"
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
