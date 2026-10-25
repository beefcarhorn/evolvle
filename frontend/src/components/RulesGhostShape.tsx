import { useLayoutEffect, useRef } from "react";
import { buildBlockScene, CELL, drawBlockFrame, type BlockStyleKey } from "../lib/blockRender";
import type { RulesGhost } from "../lib/rulesScripts";

type Props = {
  ghost: RulesGhost;
  cols: number;
  landed: boolean;
};

const LANDED_FADE_DELAY_MS = 120;
const LANDED_FADE_MS = 320;

function boundingBox(cells: number[], cols: number) {
  const rows = cells.map((cell) => Math.floor(cell / cols));
  const columns = cells.map((cell) => cell % cols);
  const top = Math.min(...rows);
  const left = Math.min(...columns);
  return { rows, columns, top, left, height: Math.max(...rows) - top + 1, width: Math.max(...columns) - left + 1 };
}

/**
 * A copy of some blue tiles, drawn in board px over the rules board, that
 * slides (and maybe rotates) to its destination and fades once it has landed.
 */
export default function RulesGhostShape({ ghost, cols, landed }: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const { top, left, width, height } = boundingBox(ghost.cells, cols);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) {
      return;
    }
    const { rows, columns, top, left, width, height } = boundingBox(ghost.cells, cols);
    // Oversampled so the copy stays crisp on scaled-up or high-density boards.
    const ratio = Math.min(4, (window.devicePixelRatio || 1) * 2);
    canvas.width = Math.round(width * CELL * ratio);
    canvas.height = Math.round(height * CELL * ratio);
    const cells: (BlockStyleKey | null)[] = Array.from({ length: width * height }, () => null);
    ghost.cells.forEach((_, i) => {
      cells[(rows[i] - top) * width + (columns[i] - left)] = "player";
    });
    drawBlockFrame(ctx, { scene: buildBlockScene(height, width, cells), pointer: null });
  }, [ghost, cols]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) {
      return;
    }
    const end = `translate(${ghost.dx * CELL}px, ${ghost.dy * CELL}px) rotate(${ghost.rotate ?? 0}deg)`;
    if (landed) {
      wrap.style.transform = end;
      const fade = wrap.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: LANDED_FADE_MS,
        delay: LANDED_FADE_DELAY_MS,
        easing: "ease-out",
        fill: "forwards",
      });
      return () => fade.cancel();
    }
    wrap.style.transform = "";
    const move = wrap.animate([{ transform: "translate(0, 0) rotate(0deg)" }, { transform: end }], {
      duration: ghost.moveMs,
      easing: "cubic-bezier(0.45, 0, 0.25, 1)",
      fill: "forwards",
    });
    return () => move.cancel();
  }, [ghost, landed]);

  return (
    <div
      ref={wrapRef}
      className="rules-ghost"
      style={{ left: left * CELL, top: top * CELL, width: width * CELL, height: height * CELL }}
    >
      <canvas ref={canvasRef} className="rules-ghost-canvas" />
    </div>
  );
}
