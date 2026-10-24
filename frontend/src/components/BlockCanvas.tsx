import { useLayoutEffect, useRef, useState } from "react";
import {
  buildBlockScene,
  CELL,
  drawBlockFrame,
  type BlockCells,
  type BlockScene,
  type BoardPointer,
} from "../lib/blockRender";
import { BlockGLRenderer } from "../lib/blockGL";
import { BlockPress } from "../lib/blockPress";
import { BlockSim } from "../lib/blockSim";

type Props = {
  rows: number;
  cols: number;
  cells: BlockCells;
  scale: number;
};

type Backend = "gl" | "2d";

type Renderer = {
  readonly animated: boolean;
  draw(sim: BlockSim, pointer: BoardPointer | null, press: BlockPress): void;
  dispose(): void;
};

const MAX_BACKING_PX = 4096;

function backingRatio(scale: number): number {
  const dpr = window.devicePixelRatio || 1;
  const pinch = Math.max(1, window.visualViewport?.scale ?? 1);
  return dpr * scale * pinch;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** Static Path2D renderer for when WebGL2 is unavailable; shows settled states only. */
function createCanvas2DRenderer(canvas: HTMLCanvasElement): Renderer {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D is unavailable");
  }
  let cached: { cells: BlockCells; rows: number; cols: number; scene: BlockScene } | null = null;
  return {
    animated: false,
    draw(sim, pointer) {
      if (!cached || cached.cells !== sim.cells || cached.rows !== sim.rows || cached.cols !== sim.cols) {
        cached = { cells: sim.cells, rows: sim.rows, cols: sim.cols, scene: buildBlockScene(sim.rows, sim.cols, sim.cells) };
      }
      drawBlockFrame(ctx, { scene: cached.scene, pointer });
    },
    dispose() {},
  };
}

/**
 * Draws fusable blocks over the board grid. Must be rendered as a child of the
 * element that receives board pointer events; it listens there for pointer
 * position without intercepting events itself.
 */
export default function BlockCanvas({ rows, cols, cells, scale }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [backend, setBackend] = useState<Backend>("gl");
  const simRef = useRef<BlockSim | null>(null);
  simRef.current ??= new BlockSim();
  const pressRef = useRef<BlockPress | null>(null);
  pressRef.current ??= new BlockPress();
  const propsRef = useRef({ rows, cols, cells, scale });
  propsRef.current = { rows, cols, cells, scale };
  const pointerRef = useRef<BoardPointer | null>(null);
  const syncRef = useRef<() => void>(() => undefined);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    const sim = simRef.current;
    const press = pressRef.current;
    if (!canvas || !host || !sim || !press) {
      return;
    }
    press.reset();

    let frame: number | null = null;
    let lastTime = 0;
    let renderer: Renderer;

    const render = () => {
      const { rows: r, cols: c, scale: s } = propsRef.current;
      const boardWidth = c * CELL;
      const boardHeight = r * CELL;
      const ratio = Math.min(backingRatio(s), MAX_BACKING_PX / Math.max(boardWidth, boardHeight, 1));
      const width = Math.max(1, Math.round(boardWidth * ratio));
      const height = Math.max(1, Math.round(boardHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      renderer.draw(sim, pointerRef.current, press);
    };

    const tick = (now: number) => {
      frame = null;
      const dt = (now - lastTime) / 1000;
      const simMoving = sim.step(dt);
      const pointer = renderer.animated && !prefersReducedMotion() ? pointerRef.current : null;
      const pressMoving = press.step(dt, pointer, sim.cells);
      lastTime = now;
      render();
      if (simMoving || pressMoving) {
        frame = requestAnimationFrame(tick);
      }
    };

    const requestDraw = () => {
      if (frame === null) {
        lastTime = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };

    try {
      renderer = backend === "gl" ? new BlockGLRenderer(canvas, requestDraw) : createCanvas2DRenderer(canvas);
    } catch (error) {
      if (backend === "gl") {
        console.warn("Falling back to static block rendering:", error);
        setBackend("2d");
      } else {
        console.error(error);
      }
      return;
    }

    const readPointer = (event: PointerEvent, pressed: boolean): BoardPointer => {
      const rect = canvas.getBoundingClientRect();
      const { rows: r, cols: c } = propsRef.current;
      const boardWidth = c * CELL;
      const boardHeight = r * CELL;
      const x = rect.width > 0 ? ((event.clientX - rect.left) * boardWidth) / rect.width : 0;
      const y = rect.height > 0 ? ((event.clientY - rect.top) * boardHeight) / rect.height : 0;
      const col = Math.floor(x / CELL);
      const row = Math.floor(y / CELL);
      const inside = col >= 0 && row >= 0 && col < c && row < r;
      return { x, y, cell: inside ? row * c + col : null, pressed, pointerType: event.pointerType };
    };

    const setPointer = (next: BoardPointer | null) => {
      pointerRef.current = next;
      requestDraw();
    };

    const onDown = (event: PointerEvent) => {
      if (event.isPrimary) setPointer(readPointer(event, true));
    };
    const onMove = (event: PointerEvent) => {
      if (event.isPrimary) setPointer(readPointer(event, event.buttons !== 0));
    };
    const onUp = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      setPointer(event.pointerType === "mouse" ? readPointer(event, false) : null);
    };
    const onCancel = (event: PointerEvent) => {
      if (event.isPrimary) setPointer(null);
    };
    const onLeave = (event: PointerEvent) => {
      if (event.isPrimary && event.pointerType === "mouse") setPointer(null);
    };

    host.addEventListener("pointerdown", onDown, { passive: true });
    host.addEventListener("pointermove", onMove, { passive: true });
    host.addEventListener("pointerup", onUp, { passive: true });
    host.addEventListener("pointercancel", onCancel, { passive: true });
    host.addEventListener("pointerleave", onLeave, { passive: true });
    window.addEventListener("resize", requestDraw);
    window.visualViewport?.addEventListener("resize", requestDraw);

    // Draws the new state in the same frame as the board DOM, then animates on.
    syncRef.current = () => {
      const { rows: r, cols: c, cells: next } = propsRef.current;
      sim.setCells(r, c, next, renderer.animated && !prefersReducedMotion());
      render();
      if (sim.moving || press.moving || pointerRef.current?.pressed) {
        requestDraw();
      }
    };
    syncRef.current();

    return () => {
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
      syncRef.current = () => undefined;
      renderer.dispose();
      host.removeEventListener("pointerdown", onDown);
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerup", onUp);
      host.removeEventListener("pointercancel", onCancel);
      host.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("resize", requestDraw);
      window.visualViewport?.removeEventListener("resize", requestDraw);
    };
  }, [backend]);

  useLayoutEffect(() => {
    syncRef.current();
  }, [rows, cols, cells, scale]);

  return <canvas key={backend} ref={canvasRef} className="block-canvas" aria-hidden="true" />;
}
