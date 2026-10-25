import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import BlockCanvas from "./BlockCanvas";
import { CELL, type BlockStyleKey } from "../lib/blockRender";
import { edgeConnectedShaded } from "../lib/appUtils";

type Tool = "block" | "draft" | "shaded" | "erase" | "arrow";

type Props = {
  rows: number;
  cols: number;
  blocks: Set<number>;
  draftBlocks: Set<number>;
  shaded: Set<number>;
  arrowPaths: number[][];
  highlightedCells?: Set<number>;
  highlightedArrows?: Set<number>;
  tool: Tool;
  onBlocksChange: (next: Set<number>) => void;
  onDraftBlocksChange: (next: Set<number>) => void;
  onShadedChange: (next: Set<number>) => void;
  onArrowPathsChange: (next: number[][]) => void;
  onCommit?: () => void;
};

type PaintMode = "block" | "draft" | "shaded" | "erase";

const EMPTY_CELLS = new Set<number>();

const PREVIEW_BLOCK_STYLES: Record<string, BlockStyleKey> = {
  "cell-preview-block": "preview-block",
  "cell-preview-draft": "preview-draft",
  "cell-preview-erase": "preview-erase",
  "cell-preview-arrow": "preview-arrow",
};

function adjacent(a: number, b: number, cols: number): boolean {
  const ar = Math.floor(a / cols);
  const ac = a % cols;
  const br = Math.floor(b / cols);
  const bc = b % cols;
  return Math.abs(ar - br) + Math.abs(ac - bc) === 1;
}

type OutlineSegment = { x1: number; y1: number; x2: number; y2: number; invalid: boolean };

/**
 * Dashed lines along the board edge wherever removed (shaded) cells leave a gap
 * in it. Each run of consecutive removed cells along a side is one line, so the
 * dash pattern stays continuous across cells.
 */
function removedEdgeOutline(rows: number, cols: number, shaded: Set<number>, invalid: Set<number>): OutlineSegment[] {
  const segments: OutlineSegment[] = [];
  // Centre of the 2px outer border, measured in from the board edge.
  const inset = 1;
  const sides: Array<{ length: number; cell: (i: number) => number; line: (from: number, to: number) => [number, number, number, number] }> = [
    { length: cols, cell: (i) => i, line: (a, b) => [a, inset, b, inset] },
    { length: cols, cell: (i) => (rows - 1) * cols + i, line: (a, b) => [a, rows * CELL - inset, b, rows * CELL - inset] },
    { length: rows, cell: (i) => i * cols, line: (a, b) => [inset, a, inset, b] },
    { length: rows, cell: (i) => i * cols + cols - 1, line: (a, b) => [cols * CELL - inset, a, cols * CELL - inset, b] },
  ];
  for (const side of sides) {
    let start = -1;
    for (let i = 0; i <= side.length; i += 1) {
      const idx = i < side.length ? side.cell(i) : -1;
      const continues = start >= 0 && idx >= 0 && shaded.has(idx) && invalid.has(idx) === invalid.has(side.cell(start));
      if (start >= 0 && !continues) {
        const [x1, y1, x2, y2] = side.line(start * CELL, i * CELL);
        segments.push({ x1, y1, x2, y2, invalid: invalid.has(side.cell(start)) });
        start = -1;
      }
      if (start < 0 && idx >= 0 && shaded.has(idx)) {
        start = i;
      }
    }
  }
  return segments;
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
    highlightedCells = EMPTY_CELLS,
    highlightedArrows = EMPTY_CELLS,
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

  const openShaded = useMemo(() => edgeConnectedShaded(rows, cols, shaded), [rows, cols, shaded]);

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
    return displayArrowPaths.map((path, i) => {
      if (path.length < 2) {
        return null;
      }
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
          key={`sp-${i}`}
          points={points}
          className={invalid ? "arrow-line arrow-line-invalid" : "arrow-line"}
          markerEnd={invalid ? "url(#sandbox-arrowhead-invalid)" : "url(#sandbox-arrowhead)"}
        />
      );
    });
  }, [cols, displayArrowPaths, highlightedArrows]);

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

  const hoverPreview = hoveredIndex === null ? "" : previewClass(hoveredIndex);

  const blockCells = useMemo(
    () =>
      Array.from({ length: rows * cols }, (_, idx): BlockStyleKey | null => {
        if (shaded.has(idx) || !(blocks.has(idx) || draftBlocks.has(idx))) {
          return null;
        }
        if (idx === hoveredIndex && hoverPreview) {
          return PREVIEW_BLOCK_STYLES[hoverPreview] ?? null;
        }
        const invalid = highlightedCells.has(idx);
        if (blocks.has(idx)) {
          return invalid ? "given-invalid" : "given";
        }
        return invalid ? "player-invalid" : "player";
      }),
    [rows, cols, shaded, blocks, draftBlocks, highlightedCells, hoveredIndex, hoverPreview],
  );

  const removedOutline = useMemo(
    () => removedEdgeOutline(rows, cols, shaded, highlightedCells),
    [rows, cols, shaded, highlightedCells],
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
              <marker id="sandbox-arrowhead-invalid" markerWidth="8" markerHeight="8" refX="6" refY="3.5" orient="auto" markerUnits="strokeWidth">
                <path d="M0,0 L0,7 L7,3.5 z" className="arrow-head arrow-head-invalid" />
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
              const edgeUp = idx < cols;
              const edgeRight = idx % cols === cols - 1;
              const edgeDown = idx >= rows * cols - cols;
              const edgeLeft = idx % cols === 0;
              // The board edge counts as a join so shaded cells there have no outer outline.
              const joinsShadedUp = isShaded && (edgeUp || shaded.has(idx - cols));
              const joinsShadedRight = isShaded && (edgeRight || shaded.has(idx + 1));
              const joinsShadedDown = isShaded && (edgeDown || shaded.has(idx + cols));
              const joinsShadedLeft = isShaded && (edgeLeft || shaded.has(idx - 1));
              const className = [
                "cell",
                edgeUp ? "cell-edge-up" : "",
                edgeRight ? "cell-edge-right" : "",
                edgeDown ? "cell-edge-down" : "",
                edgeLeft ? "cell-edge-left" : "",
                isBlock ? "cell-given-square" : "",
                !isBlock && isDraftBlock ? "cell-filled" : "",
                isShaded ? "cell-given-shade" : "",
                openShaded.has(idx) ? "cell-shade-open" : "",
                isInvalid ? "cell-invalid" : "",
                joinsShadedUp ? "cell-shaded-join-up" : "",
                joinsShadedRight ? "cell-shaded-join-right" : "",
                joinsShadedDown ? "cell-shaded-join-down" : "",
                joinsShadedLeft ? "cell-shaded-join-left" : "",
                idx === hoveredIndex ? hoverPreview : "",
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
                  {blockCells[idx] === null && <span className="cell-inner" />}
                </button>
              );
            })}
            {removedOutline.length > 0 && (
              <svg width={boardWidth} height={boardHeight} className="removed-outline" aria-hidden="true">
                {removedOutline.map((segment) => (
                  <line
                    key={`${segment.x1},${segment.y1},${segment.x2},${segment.y2}`}
                    x1={segment.x1}
                    y1={segment.y1}
                    x2={segment.x2}
                    y2={segment.y2}
                    className={segment.invalid ? "removed-outline-line removed-outline-line-invalid" : "removed-outline-line"}
                  />
                ))}
              </svg>
            )}
            <BlockCanvas rows={rows} cols={cols} cells={blockCells} scale={boardScale} />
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
