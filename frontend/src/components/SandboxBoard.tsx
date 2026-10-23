import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import NotchCorners from "./NotchCorners";

type Tool = "block" | "draft" | "shaded" | "erase" | "arrow";

type Props = {
  rows: number;
  cols: number;
  blocks: Set<number>;
  draftBlocks: Set<number>;
  shaded: Set<number>;
  arrowPaths: number[][];
  highlightedCells?: Set<number>;
  tool: Tool;
  onBlocksChange: (next: Set<number>) => void;
  onDraftBlocksChange: (next: Set<number>) => void;
  onShadedChange: (next: Set<number>) => void;
  onArrowPathsChange: (next: number[][]) => void;
  onCommit?: () => void;
};

const CELL = 42;

type PaintMode = "block" | "draft" | "shaded" | "erase";

function adjacent(a: number, b: number, cols: number): boolean {
  const ar = Math.floor(a / cols);
  const ac = a % cols;
  const br = Math.floor(b / cols);
  const bc = b % cols;
  return Math.abs(ar - br) + Math.abs(ac - bc) === 1;
}

function findArrowContaining(arrowPaths: number[][], idx: number): number {
  return arrowPaths.findIndex((path) => path.includes(idx));
}

function findArrowHead(arrowPaths: number[][], idx: number): number {
  return arrowPaths.findIndex((path) => path[path.length - 1] === idx);
}

export default function SandboxBoard(props: Props) {
  const {
    rows,
    cols,
    blocks,
    draftBlocks,
    shaded,
    arrowPaths,
    highlightedCells = new Set<number>(),
    tool,
    onBlocksChange,
    onDraftBlocksChange,
    onShadedChange,
    onArrowPathsChange,
    onCommit,
  } = props;

  const [pointerDown, setPointerDown] = useState(false);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [paintMode, setPaintMode] = useState<PaintMode | null>(null);
  const [editArrowIndex, setEditArrowIndex] = useState<number | null>(null);
  const [draftArrow, setDraftArrow] = useState<number[]>([]);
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
  const activePointerIdRef = useRef<number | null>(null);
  const lastDragCellRef = useRef<number | null>(null);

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

  const displayArrowPaths = useMemo(() => {
    if (!draftArrow.length) {
      return arrowPaths;
    }
    if (editArrowIndex !== null) {
      return arrowPaths.map((path, index) => (index === editArrowIndex ? draftArrow : path));
    }
    if (draftArrow.length >= 2) {
      return [...arrowPaths, draftArrow];
    }
    return arrowPaths;
  }, [arrowPaths, draftArrow, editArrowIndex]);

  const draftHead = draftArrow.length ? draftArrow[draftArrow.length - 1] : null;

  const polylines = useMemo(() => {
    return displayArrowPaths
      .filter((path) => path.length >= 2)
      .map((path, i) => {
        const points = path
          .map((idx) => {
            const r = Math.floor(idx / cols);
            const c = idx % cols;
            return `${c * CELL + CELL / 2},${r * CELL + CELL / 2}`;
          })
          .join(" ");
        return <polyline key={`sp-${i}`} points={points} className="arrow-line" markerEnd="url(#sandbox-arrowhead)" />;
      });
  }, [cols, displayArrowPaths]);

  const isOccupiedByOtherArrow = (idx: number): boolean => {
    return arrowPaths.some((path, index) => index !== editArrowIndex && path.includes(idx));
  };

  const applyPaint = (idx: number, mode: PaintMode) => {
    const nextBlocks = new Set(blocks);
    const nextDraftBlocks = new Set(draftBlocks);
    const nextShaded = new Set(shaded);
    if (mode === "block") {
      nextBlocks.add(idx);
      nextDraftBlocks.delete(idx);
      nextShaded.delete(idx);
    } else if (mode === "draft") {
      if (blocks.has(idx)) {
        return;
      }
      nextDraftBlocks.add(idx);
      nextBlocks.delete(idx);
      nextShaded.delete(idx);
    } else if (mode === "shaded") {
      nextShaded.add(idx);
      nextBlocks.delete(idx);
      nextDraftBlocks.delete(idx);
    } else {
      nextBlocks.delete(idx);
      nextDraftBlocks.delete(idx);
      nextShaded.delete(idx);
    }
    onBlocksChange(nextBlocks);
    onDraftBlocksChange(nextDraftBlocks);
    onShadedChange(nextShaded);
  };

  const eraseArrowHeadAt = (idx: number): boolean => {
    const headIndex = findArrowHead(arrowPaths, idx);
    if (headIndex < 0) {
      return false;
    }
    const nextPaths = [...arrowPaths];
    const targetPath = nextPaths[headIndex];
    if (targetPath.length <= 2) {
      nextPaths.splice(headIndex, 1);
    } else {
      nextPaths[headIndex] = targetPath.slice(0, -1);
    }
    onArrowPathsChange(nextPaths);
    return true;
  };

  const finalizeArrow = () => {
    if (!draftArrow.length && editArrowIndex === null) {
      return;
    }

    const nextPaths = [...arrowPaths];
    if (editArrowIndex !== null) {
      if (draftArrow.length >= 2) {
        nextPaths[editArrowIndex] = draftArrow;
      } else {
        nextPaths.splice(editArrowIndex, 1);
      }
    } else if (draftArrow.length >= 2) {
      nextPaths.push(draftArrow);
    }

    onArrowPathsChange(nextPaths);
    setDraftArrow([]);
    setEditArrowIndex(null);
    onCommit?.();
  };

  const onArrowEnter = (idx: number) => {
    setDraftArrow((prev) => {
      if (!prev.length) {
        return [idx];
      }
      const last = prev[prev.length - 1];
      if (idx === last) {
        return prev;
      }
      if (prev.length >= 2 && idx === prev[prev.length - 2]) {
        return prev.slice(0, -1);
      }
      if (!adjacent(last, idx, cols)) {
        return prev;
      }
      if (prev.includes(idx) || isOccupiedByOtherArrow(idx)) {
        return prev;
      }
      return [...prev, idx];
    });
  };

  const previewClass = (idx: number): string => {
    if (hoveredIndex !== idx) {
      return "";
    }
    if (tool === "arrow") {
      return "cell-preview-arrow";
    }
    const mode = paintMode
      ?? (tool === "erase"
        ? "erase"
        : tool === "block"
          ? (blocks.has(idx) ? "erase" : "block")
          : tool === "draft"
            ? (draftBlocks.has(idx) ? "erase" : "draft")
            : shaded.has(idx)
              ? "erase"
              : "shaded");
    if (mode === "erase") {
      return "cell-preview-erase";
    }
    if (mode === "block") {
      return "cell-preview-block";
    }
    if (mode === "draft") {
      return "cell-preview-draft";
    }
    return "cell-preview-shaded";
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

  const finishPointerInteraction = () => {
    const activePointerId = activePointerIdRef.current;
    const captureTarget = captureTargetRef.current;
    if (
      activePointerId !== null
      && captureTarget
      && captureTarget.hasPointerCapture?.(activePointerId)
    ) {
      captureTarget.releasePointerCapture(activePointerId);
    }
    setPointerDown(false);
    setPaintMode(null);
    setHoveredIndex(null);
    activePointerIdRef.current = null;
    captureTargetRef.current = null;
    lastDragCellRef.current = null;
    if (tool === "arrow") {
      finalizeArrow();
    } else {
      onCommit?.();
    }
  };

  const isSolid = (r: number, c: number): boolean => {
    if (r < 0 || c < 0 || r >= rows || c >= cols) {
      return false;
    }
    const i = r * cols + c;
    return !shaded.has(i) && (blocks.has(i) || draftBlocks.has(i));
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
            if (!pointerDown) {
              return;
            }
            finishPointerInteraction();
          }}
        >
          <svg width={boardWidth} height={boardHeight} className="arrow-overlay">
            <defs>
              <marker id="sandbox-arrowhead" markerWidth="8" markerHeight="8" refX="6" refY="3.5" orient="auto" markerUnits="strokeWidth">
                <path d="M0,0 L0,7 L7,3.5 z" className="arrow-head" />
              </marker>
            </defs>
            {polylines}
            {draftHead !== null && (
              <circle
                cx={(draftHead % cols) * CELL + CELL / 2}
                cy={Math.floor(draftHead / cols) * CELL + CELL / 2}
                r={4}
                className="arrow-draft-head"
              />
            )}
          </svg>

          <div
            ref={boardRef}
            className="board"
            style={{ gridTemplateColumns: `repeat(${cols}, ${CELL}px)` }}
            onDragStart={(event) => event.preventDefault()}
            onPointerMove={(event) => {
              const idx = getCellIndexFromPoint(event.clientX, event.clientY);
              setHoveredIndex(idx);
              if (!pointerDown || activePointerIdRef.current !== event.pointerId || idx === null || idx === lastDragCellRef.current) {
                return;
              }
              lastDragCellRef.current = idx;
              if (tool === "arrow") {
                onArrowEnter(idx);
                return;
              }
              if (tool === "erase") {
                eraseArrowHeadAt(idx);
              }
              if (paintMode) {
                applyPaint(idx, paintMode);
              }
            }}
            onPointerUp={(event) => {
              if (activePointerIdRef.current !== null && activePointerIdRef.current !== event.pointerId) {
                return;
              }
              finishPointerInteraction();
            }}
            onPointerCancel={(event) => {
              if (activePointerIdRef.current !== null && activePointerIdRef.current !== event.pointerId) {
                return;
              }
              finishPointerInteraction();
            }}
            onLostPointerCapture={() => {
              if (!pointerDown) {
                return;
              }
              finishPointerInteraction();
            }}
          >
            {Array.from({ length: rows * cols }, (_, idx) => {
              const isBlock = blocks.has(idx);
              const isDraftBlock = draftBlocks.has(idx);
              const isShaded = shaded.has(idx);
              const isInvalid = highlightedCells.has(idx);
              const joinsFilledUp = !isShaded && idx >= cols && !shaded.has(idx - cols) && (blocks.has(idx - cols) || draftBlocks.has(idx - cols));
              const joinsFilledRight = !isShaded && (idx % cols) < cols - 1 && !shaded.has(idx + 1) && (blocks.has(idx + 1) || draftBlocks.has(idx + 1));
              const joinsFilledDown = !isShaded && idx < rows * cols - cols && !shaded.has(idx + cols) && (blocks.has(idx + cols) || draftBlocks.has(idx + cols));
              const joinsFilledLeft = !isShaded && (idx % cols) > 0 && !shaded.has(idx - 1) && (blocks.has(idx - 1) || draftBlocks.has(idx - 1));
              const joinsShadedUp = isShaded && idx >= cols && shaded.has(idx - cols);
              const joinsShadedRight = isShaded && (idx % cols) < cols - 1 && shaded.has(idx + 1);
              const joinsShadedDown = isShaded && idx < rows * cols - cols && shaded.has(idx + cols);
              const joinsShadedLeft = isShaded && (idx % cols) > 0 && shaded.has(idx - 1);
              const row = Math.floor(idx / cols);
              const col = idx % cols;
              const isSolidCell = !isShaded && (isBlock || isDraftBlock);
              const notchTL = isSolidCell && joinsFilledUp && joinsFilledLeft && !isSolid(row - 1, col - 1);
              const notchTR = isSolidCell && joinsFilledUp && joinsFilledRight && !isSolid(row - 1, col + 1);
              const notchBL = isSolidCell && joinsFilledDown && joinsFilledLeft && !isSolid(row + 1, col - 1);
              const notchBR = isSolidCell && joinsFilledDown && joinsFilledRight && !isSolid(row + 1, col + 1);
              const className = [
                "cell",
                isBlock ? "cell-given-square" : "",
                !isBlock && isDraftBlock ? "cell-filled" : "",
                isShaded ? "cell-given-shade" : "",
                isInvalid ? "cell-invalid" : "",
                joinsShadedUp ? "cell-shaded-join-up" : "",
                joinsShadedRight ? "cell-shaded-join-right" : "",
                joinsShadedDown ? "cell-shaded-join-down" : "",
                joinsShadedLeft ? "cell-shaded-join-left" : "",
                joinsFilledUp ? "cell-filled-join-up" : "",
                joinsFilledRight ? "cell-filled-join-right" : "",
                joinsFilledDown ? "cell-filled-join-down" : "",
                joinsFilledLeft ? "cell-filled-join-left" : "",
                previewClass(idx),
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <button
                  key={idx}
                  type="button"
                  className={className}
                  onPointerDown={(event) => {
                    event.preventDefault();
                    activePointerIdRef.current = event.pointerId;
                    captureTargetRef.current = event.currentTarget;
                    lastDragCellRef.current = idx;
                    setPointerDown(true);
                    event.currentTarget.setPointerCapture(event.pointerId);

                    if (tool === "arrow") {
                      const headIndex = findArrowHead(arrowPaths, idx);
                      if (headIndex >= 0) {
                        setEditArrowIndex(headIndex);
                        setDraftArrow([...arrowPaths[headIndex]]);
                        return;
                      }

                      const containing = findArrowContaining(arrowPaths, idx);
                      if (containing >= 0) {
                        const path = arrowPaths[containing];
                        const cut = path.slice(0, path.indexOf(idx) + 1);
                        setEditArrowIndex(containing);
                        setDraftArrow(cut);
                        return;
                      }

                      setEditArrowIndex(null);
                      setDraftArrow([idx]);
                      return;
                    }

                    if (tool === "erase") {
                      eraseArrowHeadAt(idx);
                    }

                    let mode: PaintMode = "erase";
                    if (tool === "erase") {
                      mode = "erase";
                    } else if (tool === "block") {
                      mode = isBlock ? "erase" : "block";
                    } else if (tool === "draft") {
                      mode = isDraftBlock ? "erase" : "draft";
                    } else {
                      mode = isShaded ? "erase" : "shaded";
                    }
                    setPaintMode(mode);
                    applyPaint(idx, mode);
                  }}
                  onPointerEnter={() => {
                    setHoveredIndex(idx);
                  }}
                  onPointerMove={() => setHoveredIndex(idx)}
                  onPointerLeave={() => setHoveredIndex((prev) => (prev === idx ? null : prev))}
                  onContextMenu={(event) => event.preventDefault()}
                  data-cell-index={idx}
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
