import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import BlockCanvas from "./BlockCanvas";
import { CELL, type BlockStyleKey } from "../lib/blockRender";
import { edgeConnectedShaded } from "../lib/appUtils";

type Props = {
  rows: number;
  cols: number;
  givenSquares: Set<number>;
  givenShaded: Set<number>;
  arrowPaths: number[][];
  filledCells: Set<number>;
  highlightedCells: Set<number>;
  highlightedArrows?: Set<number>;
  disabled?: boolean;
  dimWhenDisabled?: boolean;
  /** Drawn over the board in unscaled board px. */
  overlay?: ReactNode;
  onChange: (next: Set<number>) => void;
};

const NO_ARROWS = new Set<number>();

export default function EvolminoBoard({
  rows,
  cols,
  givenSquares,
  givenShaded,
  arrowPaths,
  filledCells,
  highlightedCells,
  highlightedArrows = NO_ARROWS,
  disabled = false,
  dimWhenDisabled = true,
  overlay,
  onChange,
}: Props) {
  // Several boards can be on screen at once (e.g. the rules modal over the daily board).
  const markerId = `arrowhead-${useId().replace(/:/g, "")}`;
  const [viewportWidth, setViewportWidth] = useState<number>(() => (typeof window === "undefined" ? 1200 : window.innerWidth));
  const [hostWidth, setHostWidth] = useState<number>(0);
  const [scrollIndicator, setScrollIndicator] = useState<{ visible: boolean; width: number; offset: number }>({
    visible: false,
    width: 0,
    offset: 0,
  });
  const hostRef = useRef<HTMLDivElement | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const captureTargetRef = useRef<HTMLElement | null>(null);
  const pointerDownRef = useRef(false);
  const dragModeRef = useRef<"fill" | "erase" | null>(null);
  const dragFilledRef = useRef<Set<number>>(new Set(filledCells));
  const activePointerIdRef = useRef<number | null>(null);
  const lastDragCellRef = useRef<number | null>(null);

  const lockedFilled = useMemo(() => new Set(givenSquares), [givenSquares]);
  const openShaded = useMemo(() => edgeConnectedShaded(rows, cols, givenShaded), [rows, cols, givenShaded]);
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
    if (pointerDownRef.current) {
      return;
    }
    dragFilledRef.current = new Set(filledCells);
  }, [filledCells]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }

    const syncWidth = () => setHostWidth(host.clientWidth);
    const syncIndicator = () => {
      const viewport = host.clientWidth;
      const content = host.scrollWidth;
      const overflow = content - viewport;
      if (overflow <= 2) {
        setScrollIndicator((prev) => (prev.visible ? { visible: false, width: 0, offset: 0 } : prev));
        return;
      }
      const thumbWidth = Math.max(28, Math.min(viewport, (viewport / content) * viewport));
      const maxOffset = Math.max(0, viewport - thumbWidth);
      const offset = overflow > 0 ? (host.scrollLeft / overflow) * maxOffset : 0;
      setScrollIndicator((prev) => {
        if (
          prev.visible
          && Math.abs(prev.width - thumbWidth) < 0.5
          && Math.abs(prev.offset - offset) < 0.5
        ) {
          return prev;
        }
        return { visible: true, width: thumbWidth, offset };
      });
    };

    const syncLayout = () => {
      syncWidth();
      syncIndicator();
    };

    syncLayout();
    host.addEventListener("scroll", syncIndicator, { passive: true });

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => syncLayout());
      observer.observe(host);
      return () => {
        host.removeEventListener("scroll", syncIndicator);
        observer.disconnect();
      };
    }

    window.addEventListener("resize", syncLayout);
    return () => {
      host.removeEventListener("scroll", syncIndicator);
      window.removeEventListener("resize", syncLayout);
    };
  }, [boardHeight, boardWidth]);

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
    const baseFilled = pointerDownRef.current ? dragFilledRef.current : filledCells;
    const next = new Set(baseFilled);
    if (mode === "fill") {
      if (next.has(idx)) {
        return;
      }
      next.add(idx);
    } else {
      if (!next.has(idx)) {
        return;
      }
      next.delete(idx);
    }
    dragFilledRef.current = next;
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
    const activePointerId = activePointerIdRef.current;
    const captureTarget = captureTargetRef.current;
    if (
      activePointerId !== null
      && captureTarget
      && captureTarget.hasPointerCapture?.(activePointerId)
    ) {
      captureTarget.releasePointerCapture(activePointerId);
    }
    pointerDownRef.current = false;
    dragModeRef.current = null;
    activePointerIdRef.current = null;
    captureTargetRef.current = null;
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

    const invalid = highlightedArrows.has(i);
    return (
      <polyline
        key={`p-${i}`}
        points={points}
        className={invalid ? "arrow-line arrow-line-invalid" : "arrow-line"}
        markerEnd={`url(#${invalid ? `${markerId}-invalid` : markerId})`}
      />
    );
  });

  const blockCells = useMemo(
    () =>
      Array.from({ length: rows * cols }, (_, idx): BlockStyleKey | null => {
        if (givenShaded.has(idx)) {
          return null;
        }
        const invalid = highlightedCells.has(idx);
        if (lockedFilled.has(idx)) {
          return invalid ? "given-invalid" : "given";
        }
        if (filledCells.has(idx)) {
          return invalid ? "player-invalid" : "player";
        }
        return null;
      }),
    [rows, cols, givenShaded, lockedFilled, filledCells, highlightedCells],
  );

  return (
    <div className="board-scale-host" ref={hostRef}>
      <div className="board-scale-shell" style={boardScaleStyle}>
        <div
          className="board-wrap"
          onPointerLeave={(event) => {
            if (event.pointerType === "touch") {
              return;
            }
            if (!pointerDownRef.current) {
              return;
            }
            finishDrag();
          }}
        >
          <svg width={boardWidth} height={boardHeight} className="arrow-overlay">
          <defs>
            <marker
              id={markerId}
              markerWidth="8"
              markerHeight="8"
              refX="6"
              refY="3.5"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M0,0 L0,7 L7,3.5 z" className="arrow-head" />
            </marker>
            <marker
              id={`${markerId}-invalid`}
              markerWidth="8"
              markerHeight="8"
              refX="6"
              refY="3.5"
              orient="auto"
              markerUnits="strokeWidth"
            >
              <path d="M0,0 L0,7 L7,3.5 z" className="arrow-head arrow-head-invalid" />
            </marker>
          </defs>
          {polylines}
        </svg>

          <div
            ref={boardRef}
            className={disabled && dimWhenDisabled ? "board board-disabled" : "board"}
            style={{ gridTemplateColumns: `repeat(${cols}, ${CELL}px)` }}
            onDragStart={(event) => event.preventDefault()}
            onPointerMove={(event) => {
              const dragMode = dragModeRef.current;
              if (!pointerDownRef.current || !dragMode || activePointerIdRef.current !== event.pointerId) {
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
            onPointerLeave={(event) => {
              if (event.pointerType === "touch") {
                return;
              }
              if (!pointerDownRef.current) {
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
              if (!pointerDownRef.current) {
                return;
              }
              finishDrag();
            }}
          >
            {Array.from({ length: rows * cols }, (_, idx) => {
              const forcedSquare = lockedFilled.has(idx);
              const forcedShade = givenShaded.has(idx);
              const edgeUp = idx < cols;
              const edgeRight = idx % cols === cols - 1;
              const edgeDown = idx >= rows * cols - cols;
              const edgeLeft = idx % cols === 0;
              // The board edge counts as a join so shaded cells there have no outer outline.
              const joinsShadedUp = forcedShade && (edgeUp || givenShaded.has(idx - cols));
              const joinsShadedRight = forcedShade && (edgeRight || givenShaded.has(idx + 1));
              const joinsShadedDown = forcedShade && (edgeDown || givenShaded.has(idx + cols));
              const joinsShadedLeft = forcedShade && (edgeLeft || givenShaded.has(idx - 1));
              const filled = forcedSquare || filledCells.has(idx);
              const klass = [
                "cell",
                edgeUp ? "cell-edge-up" : "",
                edgeRight ? "cell-edge-right" : "",
                edgeDown ? "cell-edge-down" : "",
                edgeLeft ? "cell-edge-left" : "",
                forcedSquare ? "cell-given-square" : "",
                forcedShade ? "cell-given-shade" : "",
                openShaded.has(idx) ? "cell-shade-open" : "",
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
                  dragFilledRef.current = new Set(filledCells);
                  activePointerIdRef.current = event.pointerId;
                  captureTargetRef.current = event.currentTarget;
                  lastDragCellRef.current = idx;
                  pointerDownRef.current = true;
                  dragModeRef.current = mode;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  applyCell(idx, mode);
                }}
                data-cell-index={idx}
                onContextMenu={(event) => event.preventDefault()}
                title={`Cell ${idx}`}
                aria-label={`cell-${idx}`}
                type="button"
              >
                {blockCells[idx] === null && <span className="cell-inner" />}
              </button>
            );
            })}
            <BlockCanvas rows={rows} cols={cols} cells={blockCells} scale={boardScale} />
          </div>
          {overlay}
        </div>
      </div>
      {scrollIndicator.visible && (
        <div className="board-scroll-indicator" aria-hidden="true">
          <span
            className="board-scroll-indicator-thumb"
            style={{ width: `${scrollIndicator.width}px`, transform: `translateX(${scrollIndicator.offset}px)` }}
          />
        </div>
      )}
    </div>
  );
}
