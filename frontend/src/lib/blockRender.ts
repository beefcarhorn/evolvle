export const CELL = 42;

export const INSET = 5;
export const BORDER = 2;
export const RADIUS = 3;
// Pieces reach this far past the cell edge into a joined neighbour so that
// differently coloured cells in one group never leave an anti-aliased gap.
const SEAM_OVERLAP = 1;
// Distance either side of the edge between two fused, differently styled
// cells over which their colours blend. At most CELL / 2.
export const SEAM_GRADIENT = 12;

export type BlockStyleKey =
  | "given"
  | "given-invalid"
  | "player"
  | "player-invalid"
  | "preview-block"
  | "preview-draft"
  | "preview-erase"
  | "preview-arrow";

export type BlockStyle = {
  border: string;
  fill: string;
  glow?: { color: string; blur: number };
};

export const BLOCK_STYLES: Record<BlockStyleKey, BlockStyle> = {
  given: { border: "#9caab8", fill: "#3d4957" },
  "given-invalid": { border: "#ffc2d6", fill: "#2a2635" },
  player: { border: "#69c5ff", fill: "#142738", glow: { color: "rgb(84 171 231 / 45%)", blur: 6 } },
  "player-invalid": { border: "#ff8aa4", fill: "#142738" },
  "preview-block": { border: "#bccde0", fill: "#1f2d3b", glow: { color: "rgb(84 171 231 / 15%)", blur: 6 } },
  "preview-draft": { border: "#9fd8ff", fill: "#173247", glow: { color: "rgb(84 171 231 / 38%)", blur: 6 } },
  "preview-erase": { border: "#ff8ea5", fill: "#311f2a" },
  "preview-arrow": { border: "#f5be65", fill: "#352814" },
};

/** One style per cell in row-major order; null means no fusable block. */
export type BlockCells = readonly (BlockStyleKey | null)[];

/** Primary pointer in unscaled board px, tracked independently of board state. */
export type BoardPointer = {
  x: number;
  y: number;
  cell: number | null;
  pressed: boolean;
  pointerType: string;
};

type StyleLayer = {
  key: BlockStyleKey;
  outer: Path2D;
  inner: Path2D;
};

/** Edge between fused cells of different styles; `from` is left of or above `to`. */
type Seam = {
  x: number;
  y: number;
  horizontal: boolean;
  from: BlockStyleKey;
  to: BlockStyleKey;
};

export type BlockScene = {
  rows: number;
  cols: number;
  width: number;
  height: number;
  layers: StyleLayer[];
  seams: Seam[];
  outer: Path2D;
  inner: Path2D;
};

export type BlockFrame = {
  scene: BlockScene;
  pointer: BoardPointer | null;
};

type Joins = { up: boolean; right: boolean; down: boolean; left: boolean };

type PassGeometry = {
  inset: number;
  convexRadius: number;
  concaveRadius: number;
};

const OUTER_PASS: PassGeometry = { inset: INSET, convexRadius: RADIUS, concaveRadius: RADIUS };
const INNER_PASS: PassGeometry = {
  inset: INSET + BORDER,
  convexRadius: Math.max(0, RADIUS - BORDER),
  concaveRadius: RADIUS + BORDER,
};

function addRoundedRect(
  path: Path2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  [tl, tr, br, bl]: [number, number, number, number],
) {
  path.moveTo(x0 + tl, y0);
  path.lineTo(x1 - tr, y0);
  if (tr) path.arcTo(x1, y0, x1, y0 + tr, tr);
  path.lineTo(x1, y1 - br);
  if (br) path.arcTo(x1, y1, x1 - br, y1, br);
  path.lineTo(x0 + bl, y1);
  if (bl) path.arcTo(x0, y1, x0, y1 - bl, bl);
  path.lineTo(x0, y0 + tl);
  if (tl) path.arcTo(x0, y0, x0 + tl, y0, tl);
  path.closePath();
}

/** Fills the inside corner at (vx, vy); (sx, sy) points into the empty diagonal cell. */
function addConcaveFillet(path: Path2D, vx: number, vy: number, sx: number, sy: number, r: number) {
  const cx = vx + sx * r;
  const cy = vy + sy * r;
  path.moveTo(vx, vy);
  path.lineTo(cx, vy);
  path.arcTo(vx, vy, vx, cy, r);
  path.closePath();
}

/**
 * Adds the part of a group's shape that this cell owns. The union over all
 * cells of a group is the full fused outline at the given inset.
 */
function addCellRegion(
  path: Path2D,
  x0: number,
  y0: number,
  joins: Joins,
  diagonalSolid: (sx: number, sy: number) => boolean,
  { inset, convexRadius, concaveRadius }: PassGeometry,
) {
  const lo = inset;
  const hi = CELL - inset;
  const mid = CELL / 2;
  const ov = SEAM_OVERLAP;

  addRoundedRect(path, x0 + lo, y0 + lo, x0 + hi, y0 + hi, [
    !joins.up && !joins.left ? convexRadius : 0,
    !joins.up && !joins.right ? convexRadius : 0,
    !joins.down && !joins.right ? convexRadius : 0,
    !joins.down && !joins.left ? convexRadius : 0,
  ]);

  if (joins.up) path.rect(x0 + lo, y0 - ov, hi - lo, mid + ov);
  if (joins.down) path.rect(x0 + lo, y0 + mid, hi - lo, mid + ov);
  if (joins.left) path.rect(x0 - ov, y0 + lo, mid + ov, hi - lo);
  if (joins.right) path.rect(x0 + mid, y0 + lo, mid + ov, hi - lo);

  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const joinX = sx < 0 ? joins.left : joins.right;
      const joinY = sy < 0 ? joins.up : joins.down;
      if (!joinX || !joinY) {
        continue;
      }
      if (diagonalSolid(sx, sy)) {
        const qx = sx < 0 ? x0 - ov : x0 + mid;
        const qy = sy < 0 ? y0 - ov : y0 + mid;
        path.rect(qx, qy, mid + ov, mid + ov);
      } else {
        const vx = x0 + mid + sx * (mid - inset);
        const vy = y0 + mid + sy * (mid - inset);
        addConcaveFillet(path, vx, vy, sx, sy, concaveRadius);
      }
    }
  }
}

export function buildBlockScene(rows: number, cols: number, cells: BlockCells): BlockScene {
  const solid = (r: number, c: number) => r >= 0 && c >= 0 && r < rows && c < cols && cells[r * cols + c] != null;
  const byStyle = new Map<BlockStyleKey, StyleLayer>();
  const seams: Seam[] = [];
  const outer = new Path2D();
  const inner = new Path2D();

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const key = cells[r * cols + c];
      if (!key) {
        continue;
      }
      let layer = byStyle.get(key);
      if (!layer) {
        layer = { key, outer: new Path2D(), inner: new Path2D() };
        byStyle.set(key, layer);
      }
      const joins: Joins = {
        up: solid(r - 1, c),
        right: solid(r, c + 1),
        down: solid(r + 1, c),
        left: solid(r, c - 1),
      };
      const diagonalSolid = (sx: number, sy: number) => solid(r + sy, c + sx);
      const x0 = c * CELL;
      const y0 = r * CELL;
      addCellRegion(layer.outer, x0, y0, joins, diagonalSolid, OUTER_PASS);
      addCellRegion(layer.inner, x0, y0, joins, diagonalSolid, INNER_PASS);
      const rightKey = joins.right ? cells[r * cols + c + 1] : null;
      if (rightKey && rightKey !== key) {
        seams.push({ x: x0 + CELL, y: y0, horizontal: true, from: key, to: rightKey });
      }
      const downKey = joins.down ? cells[(r + 1) * cols + c] : null;
      if (downKey && downKey !== key) {
        seams.push({ x: x0, y: y0 + CELL, horizontal: false, from: key, to: downKey });
      }
    }
  }

  // Glowing styles go first so their glow never tints a neighbouring style's border.
  const layers = [...byStyle.values()].sort(
    (a, b) => Number(Boolean(BLOCK_STYLES[b.key].glow)) - Number(Boolean(BLOCK_STYLES[a.key].glow)),
  );
  for (const layer of layers) {
    outer.addPath(layer.outer);
    inner.addPath(layer.inner);
  }

  return { rows, cols, width: cols * CELL, height: rows * CELL, layers, seams, outer, inner };
}

/** Paints a gradient across each mixed-style seam, clipped to `clip`. */
function drawSeams(ctx: CanvasRenderingContext2D, scene: BlockScene, clip: Path2D, part: "border" | "fill") {
  if (scene.seams.length === 0) {
    return;
  }
  ctx.save();
  ctx.clip(clip);
  for (const { x, y, horizontal, from, to } of scene.seams) {
    const gradient = horizontal
      ? ctx.createLinearGradient(x - SEAM_GRADIENT, y, x + SEAM_GRADIENT, y)
      : ctx.createLinearGradient(x, y - SEAM_GRADIENT, x, y + SEAM_GRADIENT);
    gradient.addColorStop(0, BLOCK_STYLES[from][part]);
    gradient.addColorStop(1, BLOCK_STYLES[to][part]);
    ctx.fillStyle = gradient;
    if (horizontal) {
      ctx.fillRect(x - SEAM_GRADIENT, y + INSET, 2 * SEAM_GRADIENT, CELL - 2 * INSET);
    } else {
      ctx.fillRect(x + INSET, y - SEAM_GRADIENT, CELL - 2 * INSET, 2 * SEAM_GRADIENT);
    }
  }
  ctx.restore();
}

/** Expects the canvas backing store to already be sized; scales to fit the scene. */
export function drawBlockFrame(ctx: CanvasRenderingContext2D, { scene }: BlockFrame) {
  const { canvas } = ctx;
  const sx = canvas.width / scene.width;
  const sy = canvas.height / scene.height;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(sx, 0, 0, sy, 0, 0);

  // Every border is laid down before any fill so seams inside a group, including
  // seams between differently coloured cells, are always covered by fill.
  for (const layer of scene.layers) {
    const style = BLOCK_STYLES[layer.key];
    ctx.save();
    if (style.glow) {
      ctx.shadowColor = style.glow.color;
      // shadowBlur ignores the current transform, so it is given in backing px.
      ctx.shadowBlur = style.glow.blur * sx;
    }
    ctx.fillStyle = style.border;
    ctx.fill(layer.outer);
    ctx.restore();
  }
  drawSeams(ctx, scene, scene.outer, "border");

  for (const layer of scene.layers) {
    ctx.fillStyle = BLOCK_STYLES[layer.key].fill;
    ctx.fill(layer.inner);
  }
  drawSeams(ctx, scene, scene.inner, "fill");
}
