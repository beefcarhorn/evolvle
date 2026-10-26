import { useEffect, useRef, useState, type CSSProperties } from "react";
import { BackgroundDirector, TIMING, type BackgroundArrow, type KeepOut } from "../lib/backgroundDirector";
import { BlockGLRenderer } from "../lib/blockGL";
import { BlockPress } from "../lib/blockPress";
import { CELL } from "../lib/blockRender";
import { BlockSim } from "../lib/blockSim";

/** On-screen cell size; the sim still works in CELL board px and is scaled up. */
export const BG_CELL = 64;
const FRAME_MS = 1000 / 30;
/** Longest gap fed to the director, so a stalled tab doesn't skip ahead. */
const MAX_STEP_MS = 100;
const MAX_BACKING_PX = 4096;
const RESIZE_DEBOUNCE_MS = 200;
const ARROW_STROKE = 6;
/** How long the board takes to fade away when the animation is switched off. */
const BOARD_FADE_MS = 600;
/** How often the keep-out element is re-measured. */
const KEEP_OUT_POLL_MS = 500;
/** Extra clearance around the keep-out element, in px. */
const KEEP_OUT_MARGIN = 10;
/** Elements with this attribute are kept clear of episodes. */
const KEEP_OUT_SELECTOR = "[data-bg-keepout]";

type Grid = { rows: number; cols: number };

type Props = {
  /** Run the ambient board; when off only the glows and grid show. */
  animate: boolean;
};

function measureGrid(): Grid {
  return {
    rows: Math.max(1, Math.ceil(window.innerHeight / BG_CELL)),
    cols: Math.max(1, Math.ceil(window.innerWidth / BG_CELL)),
  };
}

function measureKeepOut(): KeepOut | null {
  const el = document.querySelector<HTMLElement>(KEEP_OUT_SELECTOR);
  if (!el) {
    return null;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) {
    return null;
  }
  return {
    r0: Math.floor((rect.top - KEEP_OUT_MARGIN) / BG_CELL),
    c0: Math.floor((rect.left - KEEP_OUT_MARGIN) / BG_CELL),
    r1: Math.floor((rect.bottom + KEEP_OUT_MARGIN) / BG_CELL),
    c1: Math.floor((rect.right + KEEP_OUT_MARGIN) / BG_CELL),
  };
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

const center = (cell: number, cols: number): [number, number] => [
  (cell % cols) * BG_CELL + BG_CELL / 2,
  Math.floor(cell / cols) * BG_CELL + BG_CELL / 2,
];

function ArrowShape({ arrow, cols }: { arrow: BackgroundArrow; cols: number }) {
  const points = arrow.path.map((cell) => center(cell, cols));
  const [hx, hy] = points[points.length - 1];
  const [px, py] = points[points.length - 2];
  const angle = (Math.atan2(hy - py, hx - px) * 180) / Math.PI;
  return (
    <g className={arrow.leaving ? "site-bg-arrow site-bg-arrow-leaving" : "site-bg-arrow"}>
      <polyline points={points.map(([x, y]) => `${x},${y}`).join(" ")} pathLength={1} className="site-bg-arrow-line" />
      {/* Same proportions as the board's arrowhead marker, in px at this stroke width. */}
      <path
        d={`M${-6 * ARROW_STROKE},${-3.5 * ARROW_STROKE} L${-6 * ARROW_STROKE},${3.5 * ARROW_STROKE} L${ARROW_STROKE},0 z`}
        transform={`translate(${hx} ${hy}) rotate(${angle})`}
        className="site-bg-arrow-head"
      />
    </g>
  );
}

/**
 * Fixed, full-viewport backdrop: glows, a grid and, while `animate` is on, an
 * ambient board where arrows appear and shapes grow along them with the block
 * shader. Each time `animate` turns on the board starts empty; turning it off
 * fades the board away. Falls back to the static grid without WebGL2 or with
 * reduced motion.
 */
export default function SiteBackground({ animate }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [supported, setSupported] = useState(true);
  const [grid, setGrid] = useState<Grid>(() => measureGrid());
  const [arrows, setArrows] = useState<BackgroundArrow[]>([]);
  const animateRef = useRef(animate);
  animateRef.current = animate;
  const setRunningRef = useRef<(on: boolean) => void>(() => undefined);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || prefersReducedMotion()) {
      setSupported(false);
      return;
    }

    const sim = new BlockSim();
    const press = new BlockPress();
    let dirty = true;
    let renderer: BlockGLRenderer;
    try {
      renderer = new BlockGLRenderer(canvas, () => {
        dirty = true;
      });
    } catch (error) {
      console.warn("Animated background unavailable:", error);
      setSupported(false);
      return;
    }

    let director: BackgroundDirector;
    let keepOutAge = Infinity;
    /** Starts over with an empty board sized to the viewport. */
    const reset = () => {
      const next = measureGrid();
      director = new BackgroundDirector(next.rows, next.cols);
      director.setKeepOut(measureKeepOut());
      keepOutAge = 0;
      sim.setCells(next.rows, next.cols, director.cells, false);
      const boardWidth = next.cols * CELL;
      const boardHeight = next.rows * CELL;
      // Rendered at no more than 1x device pixels: it sits dimmed behind the UI.
      const ratio = Math.min(
        (Math.min(window.devicePixelRatio || 1, 1) * BG_CELL) / CELL,
        MAX_BACKING_PX / Math.max(boardWidth, boardHeight),
      );
      canvas.width = Math.max(1, Math.round(boardWidth * ratio));
      canvas.height = Math.max(1, Math.round(boardHeight * ratio));
      setGrid(next);
      setArrows([]);
      dirty = true;
    };
    reset();

    let frame: number | null = null;
    let last = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const elapsed = now - last;
      if (elapsed < FRAME_MS - 1) {
        return;
      }
      last = now;
      const dt = Math.min(elapsed, MAX_STEP_MS);
      keepOutAge += dt;
      if (keepOutAge >= KEEP_OUT_POLL_MS) {
        director.setKeepOut(measureKeepOut());
        keepOutAge = 0;
      }
      const changed = director.advance(dt);
      if (changed.cells) {
        sim.setCells(director.rows, director.cols, director.cells, true);
        dirty = true;
      }
      if (changed.arrows) {
        setArrows(director.arrows);
      }
      // Skip the shader entirely while every block is at rest.
      if (sim.step(dt / 1000) || dirty) {
        renderer.draw(sim, null, press);
        dirty = false;
      }
    };
    const start = () => {
      if (frame === null && !document.hidden && animateRef.current) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };
    const stop = () => {
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
      }
    };

    let fadeTimer: number | undefined;
    setRunningRef.current = (on) => {
      window.clearTimeout(fadeTimer);
      if (on) {
        stop();
        reset();
        start();
        return;
      }
      // Keep animating under the CSS fade, then clear the board for next time.
      fadeTimer = window.setTimeout(() => {
        stop();
        reset();
        renderer.draw(sim, null, press);
      }, BOARD_FADE_MS);
    };
    start();

    const onVisibility = () => (document.hidden ? stop() : start());
    let resizeTimer: number | undefined;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        const next = measureGrid();
        // A shorter viewport (e.g. the mobile URL bar showing) is still covered, so only reset on growth.
        if (next.rows > director.rows || next.cols !== director.cols) {
          reset();
        }
      }, RESIZE_DEBOUNCE_MS);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onResize);

    return () => {
      stop();
      setRunningRef.current = () => undefined;
      window.clearTimeout(fadeTimer);
      window.clearTimeout(resizeTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
      renderer.dispose();
    };
  }, []);

  // Skips the first run: the setup effect above already honours the initial value.
  const firstRunRef = useRef(true);
  useEffect(() => {
    if (firstRunRef.current) {
      firstRunRef.current = false;
      return;
    }
    setRunningRef.current(animate);
  }, [animate]);

  const width = grid.cols * BG_CELL;
  const height = grid.rows * BG_CELL;
  const timingVars = {
    "--bg-arrow-draw": `${TIMING.arrowDraw}ms`,
    "--bg-arrow-erase": `${TIMING.arrowErase}ms`,
    "--bg-board-fade": `${BOARD_FADE_MS}ms`,
    "--bg-cell": `${BG_CELL}px`,
  } as CSSProperties;

  return (
    <div className="site-bg" aria-hidden="true" style={timingVars}>
      <div className="wordle-bg wordle-bg-main" />
      <div className="wordle-bg wordle-bg-grid" />
      {supported && (
        <div className={animate ? "wordle-bg site-bg-board" : "wordle-bg site-bg-board site-bg-board-off"}>
          <canvas ref={canvasRef} className="site-bg-canvas" style={{ width, height }} />
          <svg className="site-bg-arrows" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
            {arrows.map((arrow) => (
              <ArrowShape key={arrow.id} arrow={arrow} cols={grid.cols} />
            ))}
          </svg>
        </div>
      )}
      <div className="wordle-bg wordle-bg-vignette" />
    </div>
  );
}
