import SandboxBoard from "../components/SandboxBoard";
import CodeBox from "../components/CodeBox";

type SandboxTool = "block" | "shaded" | "erase" | "arrow";

type Props = {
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
  onCreateSandbox: () => void;
  latestCreateCode: string;
  onCopyCreateCode: () => void;
  onCopyCreateLink: () => void;
  onSandboxCommit: () => void;
};

const TOOLS: Array<{ tool: SandboxTool; label: string; keybind: string }> = [
  { tool: "block", label: "Block", keybind: "B" },
  { tool: "shaded", label: "Shaded", keybind: "S" },
  { tool: "arrow", label: "Arrow", keybind: "A" },
  { tool: "erase", label: "Erase", keybind: "E" },
];

function parseGridDimension(value: string, fallback = 8): number {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return Math.max(4, fallback);
  }
  return Math.max(4, parsed);
}

export default function CreatePage(props: Props) {
  return (
    <section className="feature-page-shell">
      <div className="feature-card tab-panel">
        <h2>Create Puzzle</h2>

        <div className="custom-controls create-size-controls">
          <div className="create-size-field">
            <label htmlFor="sandbox-rows">Rows</label>
            <input
              id="sandbox-rows"
              value={props.sandboxRows}
              onChange={(e) => props.setSandboxRows(e.target.value)}
              placeholder="rows"
            />
          </div>
          <div className="create-size-field">
            <label htmlFor="sandbox-cols">Cols</label>
            <input
              id="sandbox-cols"
              value={props.sandboxCols}
              onChange={(e) => props.setSandboxCols(e.target.value)}
              placeholder="cols"
            />
          </div>
        </div>

        <div className="create-tool-grid" role="toolbar" aria-label="Sandbox drawing tools">
          {TOOLS.map((entry) => {
            const active = props.sandboxTool === entry.tool;
            return (
              <button
                key={entry.tool}
                type="button"
                className={active ? "create-tool-btn create-tool-btn-active" : "create-tool-btn"}
                onClick={() => props.setSandboxTool(entry.tool)}
              >
                <span className={`create-tool-symbol create-tool-symbol-${entry.tool}`} aria-hidden="true" />
                <span className="create-tool-label">{entry.label}</span>
                <code className="create-tool-key">{entry.keybind}</code>
              </button>
            );
          })}
        </div>

        <p className="meta-line create-tool-meta">
          Undo: <code>Ctrl/Cmd+Z</code> · Redo: <code>Ctrl+Y</code> / <code>Ctrl/Cmd+Shift+Z</code>
        </p>

        <div className="create-board-shell">
          <div className="create-board-center">
            <SandboxBoard
              rows={parseGridDimension(props.sandboxRows || "8")}
              cols={parseGridDimension(props.sandboxCols || "8")}
              blocks={props.sandboxBlocks}
              shaded={props.sandboxShaded}
              arrowPaths={props.sandboxArrows}
              tool={props.sandboxTool}
              onBlocksChange={props.setSandboxBlocks}
              onShadedChange={props.setSandboxShaded}
              onArrowPathsChange={props.setSandboxArrows}
              onCommit={props.onSandboxCommit}
            />
          </div>
        </div>

        <div className="row create-board-actions">
          <button
            onClick={() => {
              props.setSandboxBlocks(new Set());
              props.setSandboxShaded(new Set());
              props.setSandboxArrows([]);
              props.onSandboxCommit();
            }}
          >
            Clear
          </button>
          <button onClick={props.onCreateSandbox}>Create Code</button>
        </div>

        <CodeBox code={props.latestCreateCode} onCopy={props.onCopyCreateCode} onCopyLink={props.onCopyCreateLink} />
      </div>
    </section>
  );
}
