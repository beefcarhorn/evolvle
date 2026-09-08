import { useMemo, useState } from "react";

type Props = {
  rows: number;
  cols: number;
  givenSquares: Set<number>;
  givenShaded: Set<number>;
  arrowPaths: number[][];
  filledCells: Set<number>;
  highlightedCells: Set<number>;
  disabled?: boolean;
  onChange: (next: Set<number>) => void;
};

const CELL = 42;

export default function EvolminoBoard({
  rows,
  cols,
  givenSquares,
  givenShaded,
  arrowPaths,
  filledCells,
  highlightedCells,
  disabled = false,
  onChange,
}: Props) {
  const [mouseDown, setMouseDown] = useState(false);
  const [dragMode, setDragMode] = useState<"fill" | "erase" | null>(null);

  const lockedFilled = useMemo(() => new Set(givenSquares), [givenSquares]);

  const applyCell = (idx: number, mode: "fill" | "erase") => {
    if (disabled) {
      return;
    }
    if (givenSquares.has(idx) || givenShaded.has(idx)) {
      return;
    }
    const next = new Set(filledCells);
    if (mode === "fill") {
      next.add(idx);
    } else {
      next.delete(idx);
    }
    onChange(next);
  };

  const polylines = arrowPaths.map((path, i) => {
    const points = path
      .map((idx) => {
        const r = Math.floor(idx / cols);
        const c = idx % cols;
        return `${c * CELL + CELL / 2},${r * CELL + CELL / 2}`;
      })
      .join(" ");

    return <polyline key={`p-${i}`} points={points} className="arrow-line" markerEnd="url(#arrowhead)" />;
  });

  return (
    <div
      className="board-wrap"
      onMouseLeave={() => {
        setMouseDown(false);
        setDragMode(null);
      }}
    >
      <svg width={cols * CELL} height={rows * CELL} className="arrow-overlay">
        <defs>
          <marker
            id="arrowhead"
            markerWidth="8"
            markerHeight="8"
            refX="6"
            refY="3.5"
            orient="auto"
            markerUnits="strokeWidth"
          >
            <path d="M0,0 L0,7 L7,3.5 z" className="arrow-head" />
          </marker>
        </defs>
        {polylines}
      </svg>

      <div
        className={disabled ? "board board-disabled" : "board"}
        style={{ gridTemplateColumns: `repeat(${cols}, ${CELL}px)` }}
        onMouseUp={() => {
          setMouseDown(false);
          setDragMode(null);
        }}
      >
        {Array.from({ length: rows * cols }, (_, idx) => {
          const forcedSquare = lockedFilled.has(idx);
          const forcedShade = givenShaded.has(idx);
          const filled = forcedSquare || filledCells.has(idx);
          const klass = [
            "cell",
            forcedSquare ? "cell-given-square" : "",
            forcedShade ? "cell-given-shade" : "",
            !forcedShade && filled ? "cell-filled" : "",
            highlightedCells.has(idx) ? "cell-invalid" : "",
          ]
            .filter(Boolean)
            .join(" ");

          return (
            <button
              key={idx}
              className={klass}
              onMouseDown={(e) => {
                e.preventDefault();
                if (disabled) {
                  return;
                }
                if (forcedSquare || forcedShade) {
                  return;
                }
                const mode: "fill" | "erase" = filledCells.has(idx) ? "erase" : "fill";
                setMouseDown(true);
                setDragMode(mode);
                applyCell(idx, mode);
              }}
              onMouseEnter={() => {
                if (mouseDown && dragMode) {
                  applyCell(idx, dragMode);
                }
              }}
              title={`Cell ${idx}`}
              aria-label={`cell-${idx}`}
              type="button"
            >
              <span className="cell-inner" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
