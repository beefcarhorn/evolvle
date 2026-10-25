import { useMemo } from "react";

import BlockLoader from "../components/BlockLoader";
import SandboxBoard from "../components/SandboxBoard";
import CodeBox from "../components/CodeBox";
import type { SandboxTool } from "../lib/appTypes";
import { collectIssueArrows } from "../lib/appUtils";
import type { ValidationIssue } from "../lib/types";

type Props = {
  sandboxRows: string;
  sandboxRowsValue: number;
  setSandboxRows: (next: string) => void;
  onSandboxRowsBlur: () => void;
  sandboxRowsError?: string | null;
  sandboxCols: string;
  sandboxColsValue: number;
  setSandboxCols: (next: string) => void;
  onSandboxColsBlur: () => void;
  sandboxColsError?: string | null;
  sandboxTool: SandboxTool;
  setSandboxTool: (next: SandboxTool) => void;
  sandboxBlocks: Set<number>;
  setSandboxBlocks: (next: Set<number>) => void;
  sandboxDraftBlocks: Set<number>;
  setSandboxDraftBlocks: (next: Set<number>) => void;
  sandboxShaded: Set<number>;
  setSandboxShaded: (next: Set<number>) => void;
  sandboxArrows: number[][];
  setSandboxArrows: (next: number[][]) => void;
  sandboxIssues: ValidationIssue[];
  sandboxResult: string;
  onCreateSandbox: () => void;
  /** Create Code is waiting on the server. */
  saving: boolean;
  onCheckSolution: () => void;
  latestCreateCode: string;
  onCopyCreateCode: () => void;
  onCopyCreateLink: () => void;
  onSandboxCommit: () => void;
};

const TOOLS: Array<{ tool: SandboxTool; label: string; keybind: string }> = [
  { tool: "block", label: "Block", keybind: "B" },
  { tool: "draft", label: "Draft", keybind: "D" },
  { tool: "shaded", label: "Shaded", keybind: "S" },
  { tool: "arrow", label: "Arrow", keybind: "A" },
  { tool: "erase", label: "Erase", keybind: "E" },
];

export default function CreatePage(props: Props) {
  const sandboxRowsError = props.sandboxRowsError ?? null;
  const sandboxColsError = props.sandboxColsError ?? null;
  const highlightedCells = useMemo(() => {
    const out = new Set<number>();
    for (const issue of props.sandboxIssues) {
      for (const cell of issue.cells) {
        out.add(cell);
      }
    }
    return out;
  }, [props.sandboxIssues]);
  const highlightedArrows = useMemo(() => collectIssueArrows(props.sandboxIssues), [props.sandboxIssues]);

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
              onBlur={props.onSandboxRowsBlur}
              className={sandboxRowsError ? "create-size-input-invalid" : undefined}
              inputMode="numeric"
              maxLength={4}
              placeholder="rows"
            />
            {sandboxRowsError && <small className="create-size-error">{sandboxRowsError}</small>}
          </div>
          <div className="create-size-field">
            <label htmlFor="sandbox-cols">Cols</label>
            <input
              id="sandbox-cols"
              value={props.sandboxCols}
              onChange={(e) => props.setSandboxCols(e.target.value)}
              onBlur={props.onSandboxColsBlur}
              className={sandboxColsError ? "create-size-input-invalid" : undefined}
              inputMode="numeric"
              maxLength={4}
              placeholder="cols"
            />
            {sandboxColsError && <small className="create-size-error">{sandboxColsError}</small>}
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
              rows={props.sandboxRowsValue}
              cols={props.sandboxColsValue}
              blocks={props.sandboxBlocks}
              draftBlocks={props.sandboxDraftBlocks}
              shaded={props.sandboxShaded}
              arrowPaths={props.sandboxArrows}
              highlightedCells={highlightedCells}
              highlightedArrows={highlightedArrows}
              tool={props.sandboxTool}
              onBlocksChange={props.setSandboxBlocks}
              onDraftBlocksChange={props.setSandboxDraftBlocks}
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
              props.setSandboxDraftBlocks(new Set());
              props.setSandboxShaded(new Set());
              props.setSandboxArrows([]);
              props.onSandboxCommit();
            }}
          >
            Clear
          </button>
          <button onClick={props.onCheckSolution}>Check Solution</button>
          <button onClick={props.onCreateSandbox} disabled={props.saving} className={props.saving ? "btn-busy" : undefined}>
            {props.saving && <BlockLoader size="sm" />}
            {props.saving ? "Creating..." : "Create Code"}
          </button>
        </div>

        {props.sandboxResult && <div className="result">{props.sandboxResult}</div>}
        {!!props.sandboxIssues.length && (
          <ul className="validation-errors">
            {props.sandboxIssues.map((issue, i) => (
              <li key={`${issue.code}-${i}`}>{issue.message}</li>
            ))}
          </ul>
        )}

        <CodeBox
          code={props.latestCreateCode}
          pending={props.saving}
          onCopy={props.onCopyCreateCode}
          onCopyLink={props.onCopyCreateLink}
        />
      </div>
    </section>
  );
}
