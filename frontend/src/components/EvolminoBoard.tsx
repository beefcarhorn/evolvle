import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import NotchCorners from "./NotchCorners";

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

    return <polyline key={`p-${i}`} points={points} className="arrow-line" markerEnd="url(#arrowhead)" />;
  });

  const isSolid = (r: number, c: number): boolean => {
    if (r < 0 || c < 0 || r >= rows || c >= cols) {
      return false;
    }
    const i = r * cols + c;
    return !givenShaded.has(i) && (lockedFilled.has(i) || filledCells.has(i));
  };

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
              const joinsFilledUp = !forcedShade && idx >= cols && !givenShaded.has(idx - cols) && (lockedFilled.has(idx - cols) || filledCells.has(idx - cols));
              const joinsFilledRight = !forcedShade && (idx % cols) < cols - 1 && !givenShaded.has(idx + 1) && (lockedFilled.has(idx + 1) || filledCells.has(idx + 1));
              const joinsFilledDown = !forcedShade && idx < rows * cols - cols && !givenShaded.has(idx + cols) && (lockedFilled.has(idx + cols) || filledCells.has(idx + cols));
              const joinsFilledLeft = !forcedShade && (idx % cols) > 0 && !givenShaded.has(idx - 1) && (lockedFilled.has(idx - 1) || filledCells.has(idx - 1));
              const joinsShadedUp = forcedShade && idx >= cols && givenShaded.has(idx - cols);
              const joinsShadedRight = forcedShade && (idx % cols) < cols - 1 && givenShaded.has(idx + 1);
              const joinsShadedDown = forcedShade && idx < rows * cols - cols && givenShaded.has(idx + cols);
              const joinsShadedLeft = forcedShade && (idx % cols) > 0 && givenShaded.has(idx - 1);
              const filled = forcedSquare || filledCells.has(idx);
              const row = Math.floor(idx / cols);
              const col = idx % cols;
              const notchTL = filled && joinsFilledUp && joinsFilledLeft && !isSolid(row - 1, col - 1);
              const notchTR = filled && joinsFilledUp && joinsFilledRight && !isSolid(row - 1, col + 1);
              const notchBL = filled && joinsFilledDown && joinsFilledLeft && !isSolid(row + 1, col - 1);
              const notchBR = filled && joinsFilledDown && joinsFilledRight && !isSolid(row + 1, col + 1);
              const klass = [
                "cell",
                forcedSquare ? "cell-given-square" : "",
                forcedShade ? "cell-given-shade" : "",
                joinsShadedUp ? "cell-shaded-join-up" : "",
                joinsShadedRight ? "cell-shaded-join-right" : "",
                joinsShadedDown ? "cell-shaded-join-down" : "",
                joinsShadedLeft ? "cell-shaded-join-left" : "",
                joinsFilledUp ? "cell-filled-join-up" : "",
                joinsFilledRight ? "cell-filled-join-right" : "",
                joinsFilledDown ? "cell-filled-join-down" : "",
                joinsFilledLeft ? "cell-filled-join-left" : "",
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
                <span className="cell-inner" />
                {(notchTL || notchTR || notchBL || notchBR) && (
                  <NotchCorners tl={notchTL} tr={notchTR} bl={notchBL} br={notchBR} />
                )}
              </button>
            );
            })}
          </div>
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
