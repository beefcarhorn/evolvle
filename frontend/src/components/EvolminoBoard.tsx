import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

type Props = {
  rows: number;
  cols: number;
  givenSquares: Set<number>;
  givenShaded: Set<number>;
  arrowPaths: number[][];
  filledCells: Set<number>;
  highlightedCells: Set<number>;
  disabled?: boolean;
  dimWhenDisabled?: boolean;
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
  dimWhenDisabled = true,
  onChange,
}: Props) {
  const [pointerDown, setPointerDown] = useState(false);
  const [dragMode, setDragMode] = useState<"fill" | "erase" | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() => (typeof window === "undefined" ? 1200 : window.innerWidth));
  const [hostWidth, setHostWidth] = useState<number>(0);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const lastDragCellRef = useRef<number | null>(null);

  const lockedFilled = useMemo(() => new Set(givenSquares), [givenSquares]);
  const boardWidth = cols * CELL;
  const boardHeight = rows * CELL;

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }

    const syncWidth = () => setHostWidth(host.clientWidth);
    syncWidth();

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => syncWidth());
      observer.observe(host);
      return () => observer.disconnect();
    }

    window.addEventListener("resize", syncWidth);
    return () => window.removeEventListener("resize", syncWidth);
  }, []);

  const boardScale = useMemo(() => {
    if (viewportWidth >= 980) {
      return 1;
    }
    const viewportPadding = viewportWidth < 540 ? 20 : viewportWidth < 760 ? 28 : 36;
    const viewportAvailable = Math.max(250, viewportWidth - viewportPadding);
    const containerAvailable = hostWidth > 0 ? hostWidth : viewportAvailable;
    const availableWidth = Math.min(viewportAvailable, containerAvailable);
    return Math.min(1, Math.max(0.65, availableWidth / boardWidth));
  }, [boardWidth, hostWidth, viewportWidth]);

  const boardScaleStyle: CSSProperties = {
    "--board-width": `${boardWidth}px`,
    "--board-height": `${boardHeight}px`,
    "--board-scale": String(boardScale),
  } as CSSProperties;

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

  const getCellIndexFromPoint = (clientX: number, clientY: number): number | null => {
    if (typeof document === "undefined") {
      return null;
    }
    const target = document.elementFromPoint(clientX, clientY);
    if (!(target instanceof HTMLElement)) {
      return null;
    }
    const cell = target.closest<HTMLElement>("[data-cell-index]");
    if (!cell || !boardRef.current?.contains(cell)) {
      return null;
    }
    const rawIndex = cell.dataset.cellIndex;
    if (!rawIndex) {
      return null;
    }
    const parsed = Number.parseInt(rawIndex, 10);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const finishDrag = () => {
    setPointerDown(false);
    setDragMode(null);
    activePointerIdRef.current = null;
    lastDragCellRef.current = null;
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
    <div className="board-scale-host" ref={hostRef}>
      <div className="board-scale-shell" style={boardScaleStyle}>
        <div
          className="board-wrap"
          onPointerLeave={() => {
            setPointerDown(false);
            setDragMode(null);
          }}
        >
          <svg width={boardWidth} height={boardHeight} className="arrow-overlay">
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
            ref={boardRef}
            className={disabled && dimWhenDisabled ? "board board-disabled" : "board"}
            style={{ gridTemplateColumns: `repeat(${cols}, ${CELL}px)` }}
            onPointerMove={(event) => {
              if (!pointerDown || !dragMode || activePointerIdRef.current !== event.pointerId) {
                return;
              }
              const idx = getCellIndexFromPoint(event.clientX, event.clientY);
              if (idx === null || idx === lastDragCellRef.current) {
                return;
              }
              lastDragCellRef.current = idx;
              applyCell(idx, dragMode);
            }}
            onPointerUp={(event) => {
              if (activePointerIdRef.current !== null && activePointerIdRef.current !== event.pointerId) {
                return;
              }
              finishDrag();
            }}
            onPointerLeave={() => {
              if (!pointerDown) {
                return;
              }
              finishDrag();
            }}
            onPointerCancel={(event) => {
              if (activePointerIdRef.current !== null && activePointerIdRef.current !== event.pointerId) {
                return;
              }
              finishDrag();
            }}
            onLostPointerCapture={() => {
              if (!pointerDown) {
                return;
              }
              finishDrag();
            }}
          >
            {Array.from({ length: rows * cols }, (_, idx) => {
              const forcedSquare = lockedFilled.has(idx);
              const forcedShade = givenShaded.has(idx);
              const joinsShadedUp = forcedShade && idx >= cols && givenShaded.has(idx - cols);
              const joinsShadedRight = forcedShade && (idx % cols) < cols - 1 && givenShaded.has(idx + 1);
              const joinsShadedDown = forcedShade && idx < rows * cols - cols && givenShaded.has(idx + cols);
              const joinsShadedLeft = forcedShade && (idx % cols) > 0 && givenShaded.has(idx - 1);
              const filled = forcedSquare || filledCells.has(idx);
              const klass = [
                "cell",
                forcedSquare ? "cell-given-square" : "",
                forcedShade ? "cell-given-shade" : "",
                joinsShadedUp ? "cell-shaded-join-up" : "",
                joinsShadedRight ? "cell-shaded-join-right" : "",
                joinsShadedDown ? "cell-shaded-join-down" : "",
                joinsShadedLeft ? "cell-shaded-join-left" : "",
                !forcedShade && !forcedSquare && filled ? "cell-filled" : "",
                highlightedCells.has(idx) ? "cell-invalid" : "",
              ]
              .filter(Boolean)
              .join(" ");

            return (
              <button
                key={idx}
                className={klass}
                onPointerDown={(event) => {
                  event.preventDefault();
                  if (disabled) {
                    return;
                  }
                  if (forcedSquare || forcedShade) {
                    return;
                  }
                  const mode: "fill" | "erase" = filledCells.has(idx) ? "erase" : "fill";
                  activePointerIdRef.current = event.pointerId;
                  lastDragCellRef.current = idx;
                  setPointerDown(true);
                  setDragMode(mode);
                  event.currentTarget.setPointerCapture(event.pointerId);
                  applyCell(idx, mode);
                }}
                data-cell-index={idx}
                onContextMenu={(event) => event.preventDefault()}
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
      </div>
    </div>
  );
}
