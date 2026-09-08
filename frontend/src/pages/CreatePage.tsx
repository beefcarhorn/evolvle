import SandboxBoard from "../components/SandboxBoard";
import CodeBox from "../components/CodeBox";
import PuzzlePlayPane from "../components/PuzzlePlayPane";
import type { PuzzlePayload, ValidationIssue } from "../lib/types";

type CreateMode = "random" | "sandbox";
type SandboxTool = "block" | "shaded" | "erase" | "arrow";

type Props = {
  createMode: CreateMode;
  setCreateMode: (mode: CreateMode) => void;
  createUseSize: boolean;
  setCreateUseSize: (next: boolean) => void;
  createSize: string;
  setCreateSize: (next: string) => void;
  createRows: string;
  setCreateRows: (next: string) => void;
  createCols: string;
  setCreateCols: (next: string) => void;
  createMinArrows: string;
  setCreateMinArrows: (next: string) => void;
  onGenerateRandom: () => void;
  sandboxRows: string;
  setSandboxRows: (next: string) => void;
  sandboxCols: string;
  setSandboxCols: (next: string) => void;
  sandboxTool: SandboxTool;
  setSandboxTool: (next: SandboxTool) => void;
  sandboxBlocks: Set<number>;
  setSandboxBlocks: (next: Set<number>) => void;
  sandboxShaded: Set<number>;
  setSandboxShaded: (next: Set<number>) => void;
  sandboxArrows: number[][];
  setSandboxArrows: (next: number[][]) => void;
  onApplySandboxSize: () => void;
  onCreateSandbox: () => void;
  latestCreateCode: string;
  onCopyCreateCode: () => void;
  puzzle: PuzzlePayload | null;
  filled: Set<number>;
  issues: ValidationIssue[];
  result: string;
  onFilledChange: (next: Set<number>) => void;
  onCheck: () => void;
  onReset: () => void;
  onSandboxCommit: () => void;
};

export default function CreatePage(props: Props) {
  return (
    <section className="panel tab-panel">
      <h2>Create Puzzle</h2>
      <div className="row">
        <button className={props.createMode === "random" ? "nav-btn nav-btn-active" : "nav-btn"} onClick={() => props.setCreateMode("random")}>Random</button>
        <button className={props.createMode === "sandbox" ? "nav-btn nav-btn-active" : "nav-btn"} onClick={() => props.setCreateMode("sandbox")}>Sandbox</button>
      </div>

      {props.createMode === "random" ? (
        <div className="custom-controls">
          <label><input type="checkbox" checked={props.createUseSize} onChange={(e) => props.setCreateUseSize(e.target.checked)} />Use square size</label>
          {props.createUseSize ? (
            <input value={props.createSize} onChange={(e) => props.setCreateSize(e.target.value)} placeholder="size" />
          ) : (
            <>
              <input value={props.createRows} onChange={(e) => props.setCreateRows(e.target.value)} placeholder="rows" />
              <input value={props.createCols} onChange={(e) => props.setCreateCols(e.target.value)} placeholder="cols" />
            </>
          )}
          <input value={props.createMinArrows} onChange={(e) => props.setCreateMinArrows(e.target.value)} placeholder="min arrows" />
          <button onClick={props.onGenerateRandom}>Generate</button>
        </div>
      ) : (
        <>
          <div className="custom-controls">
            <input value={props.sandboxRows} onChange={(e) => props.setSandboxRows(e.target.value)} placeholder="rows" />
            <input value={props.sandboxCols} onChange={(e) => props.setSandboxCols(e.target.value)} placeholder="cols" />
            <button onClick={props.onApplySandboxSize}>Apply Size</button>
            <button onClick={() => { props.setSandboxBlocks(new Set()); props.setSandboxShaded(new Set()); props.setSandboxArrows([]); props.onSandboxCommit(); }}>Clear</button>
            <button onClick={props.onCreateSandbox}>Create Code</button>
          </div>
          <p className="meta-line">
            Tools: <code>B</code> Block, <code>S</code> Shaded, <code>A</code> Arrow, <code>E</code> Erase · Undo: <code>Ctrl/Cmd+Z</code> · Redo: <code>Ctrl+Y</code> / <code>Ctrl/Cmd+Shift+Z</code>
          </p>
          <SandboxBoard
            rows={Math.max(4, parseInt(props.sandboxRows || "8", 10))}
            cols={Math.max(4, parseInt(props.sandboxCols || "8", 10))}
            blocks={props.sandboxBlocks}
            shaded={props.sandboxShaded}
            arrowPaths={props.sandboxArrows}
            tool={props.sandboxTool}
            onBlocksChange={props.setSandboxBlocks}
            onShadedChange={props.setSandboxShaded}
            onArrowPathsChange={props.setSandboxArrows}
            onCommit={props.onSandboxCommit}
          />
        </>
      )}

      <CodeBox code={props.latestCreateCode} onCopy={props.onCopyCreateCode} />

      {props.puzzle && (
        <PuzzlePlayPane
          title="Generated Puzzle"
          puzzle={props.puzzle}
          filled={props.filled}
          issues={props.issues}
          result={props.result}
          onFilledChange={props.onFilledChange}
          onCheck={props.onCheck}
          onReset={props.onReset}
        />
      )}
    </section>
  );
}
