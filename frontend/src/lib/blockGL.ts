import { BORDER, CELL, INSET, RADIUS, SEAM_GRADIENT, type BoardPointer } from "./blockRender";
import { MOTION } from "./blockMotion";
import type { BlockPress } from "./blockPress";
import { TEXELS_PER_CELL, type BlockSim } from "./blockSim";

const glslFloat = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

const PRESS = MOTION.press.enabled;

const VERTEX_SOURCE = `#version 300 es
in vec2 aPos;
uniform vec2 uBoard;
out vec2 vBoard;
void main() {
  vBoard = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5) * uBoard;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

/*
 * The whole board is one signed distance field D (board px, negative inside).
 * Fill is D < -BORDER and border is -BORDER <= D < 0, so the outline has the
 * same weight at every frame however the shape deforms. Every primitive below
 * is exact or slope-corrected so that D stays close to a true distance.
 *
 * Composition, all evaluated over the 3x3 cells around the pixel:
 *   faces    rounded boxes whose sides can bulge or dent (hard min)
 *   bridges  two tongues reaching between cell centres, smooth-unioned into a
 *            neck, then filleted into their faces while thinner than them
 *   vertices round unions of the bridges around a grid corner: the concave
 *            fillet of an L, and the shrinking hole in the middle of a 2x2
 * At rest every blend width is zero, so the settled shape is the exact union
 * of boxes, stadiums and r = RADIUS fillets.
 */
const FRAGMENT_SOURCE = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uState;
uniform ivec2 uGrid;
uniform float uPx;
${PRESS ? "uniform vec3 uPress;" : ""}

in vec2 vBoard;
out vec4 outColor;

const int TEXELS = ${TEXELS_PER_CELL};
const float CELL = ${glslFloat(CELL)};
const float L = CELL * 0.5;
const float HALF = ${glslFloat(CELL / 2 - INSET)};
const float GAP = ${glslFloat(INSET)};
const float RADIUS = ${glslFloat(RADIUS)};
const float BORDER = ${glslFloat(BORDER)};
const float TONGUE_ROOT = ${glslFloat(MOTION.shape.tongueRoot)};
const float TONGUE_TIP = ${glslFloat(MOTION.shape.tongueTip)};
const float NECK_BLEND = ${glslFloat(MOTION.shape.neckBlend)};
const float SWELL_BLEND = ${glslFloat(MOTION.shape.swellBlend)};
const float MENISCUS = ${glslFloat(MOTION.shape.meniscus)};
const float VERTEX_CLIP = ${glslFloat(MOTION.shape.vertexClip)};
const float SEAM_GRADIENT = ${glslFloat(SEAM_GRADIENT)};
const float BULGE_LIMIT = ${glslFloat(MOTION.bulge.limit)};
const float PRESS_RADIUS = ${glslFloat(MOTION.press.radius)};
const float BIG = 1e4;
// Width of the edge ramp in screen pixels.
const float EDGE_SOFTNESS = 1.5;

vec4 texel(ivec2 cell, int k) {
  return texelFetch(uState, ivec2(cell.x * TEXELS + k, cell.y), 0);
}

bool inGrid(ivec2 c) {
  return all(greaterThanEqual(c, ivec2(0))) && all(lessThan(c, uGrid));
}

// Polynomial smooth min. Depends only on |a - b|, so two edges further apart
// than k are left exactly as they are.
float smin(float a, float b, float k) {
  if (k <= 1e-4) return min(a, b);
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

// Circular fillet of radius r between two crossing edges; exact on both sides
// of the boundary, so the inner border offset gets radius r + BORDER.
float roundUnion(float a, float b, float r) {
  vec2 u = max(vec2(r - a, r - b), 0.0);
  return max(r, min(a, b)) - length(u);
}

// Side displacement profile: 1 mid-side, 0 with zero slope at the corners.
float bump(float u) {
  float w = max(1.0 - u * u, 0.0);
  return w * w;
}

float bumpSlope(float u) {
  return abs(u) < 1.0 ? -4.0 * u * (1.0 - u * u) : 0.0;
}

// Rounded box of half-size h with each side pushed out by b = (up, right,
// down, left) along a bump profile. Each side distance is divided by its slope
// so the border does not thin where a side curves.
float sdFace(vec2 p, float h, vec4 b) {
  if (h <= 0.0) return BIG;
  float r = min(RADIUS, h);
  float ux = p.x / h;
  float uy = p.y / h;
  float fx = bump(ux);
  float fy = bump(uy);
  float gx = bumpSlope(ux) / h;
  float gy = bumpSlope(uy) / h;
  float up = (-p.y - h - b.x * fx) * inversesqrt(1.0 + b.x * b.x * gx * gx);
  float rt = ( p.x - h - b.y * fy) * inversesqrt(1.0 + b.y * b.y * gy * gy);
  float dn = ( p.y - h - b.z * fx) * inversesqrt(1.0 + b.z * b.z * gx * gx);
  float lf = (-p.x - h - b.w * fy) * inversesqrt(1.0 + b.w * b.w * gy * gy);
  vec2 q = vec2(max(lf, rt), max(up, dn)) + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// Circle r1 at the origin joined by tangents to circle r2 at (len, 0).
float sdUnevenCapsule(vec2 p, float r1, float r2, float len) {
  vec2 q = vec2(abs(p.y), p.x);
  if (len <= abs(r1 - r2) + 1e-3) {
    return min(length(q) - r1, length(q - vec2(0.0, len)) - r2);
  }
  float b = (r1 - r2) / len;
  float a = sqrt(1.0 - b * b);
  float k = dot(q, vec2(-b, a));
  if (k < 0.0) return length(q) - r1;
  if (k > a * len) return length(q - vec2(0.0, len)) - r2;
  return dot(q, vec2(a, b)) - r1;
}

// A tongue grows out of its own cell centre toward the neighbour's. At t = 1
// it spans centre to centre with each end matching that cell's block size, so
// both tongues of a bridge coincide and form the settled stadium.
struct Tongue {
  float rr;
  float rt;
  float len;
};

Tongue makeTongue(float hRoot, float hOther, float t) {
  return Tongue(
    hRoot * mix(TONGUE_ROOT, 1.0, t),
    mix(hRoot, hOther, t) * mix(TONGUE_TIP, 1.0, t * t),
    2.0 * L * t
  );
}

float sdTongue(vec2 p, Tongue g) {
  return max(g.rr, g.rt) < 0.25 ? BIG : sdUnevenCapsule(p, g.rr, g.rt, g.len);
}

float tongueHalfWidth(Tongue g, float x) {
  if (x <= g.len) return g.len > 0.0 ? mix(g.rr, g.rt, x / g.len) : max(g.rr, g.rt);
  float o = x - g.len;
  return sqrt(max(g.rt * g.rt - o * o, 0.0));
}

// q is relative to the bridge midpoint, x running from cell X (at -L) to cell
// Y (at +L). raw is the bridge alone; merged also carries its face fillets.
void bridge(vec2 q, float hX, float hY, float fX, float fY, float e, out float raw, out float merged) {
  raw = BIG;
  merged = BIG;
  if (e <= 0.0) return;
  float t = clamp(e, 0.0, 1.0);
  Tongue gX = makeTongue(hX, hY, t);
  Tongue gY = makeTongue(hY, hX, t);
  float dX = sdTongue(vec2(q.x + L, q.y), gX);
  float dY = sdTongue(vec2(L - q.x, q.y), gY);
  // Overshoot past fused swells the join outward instead of lengthening it.
  raw = smin(dX, dY, NECK_BLEND * (1.0 - t) + SWELL_BLEND * max(e - 1.0, 0.0));
  // The fillet into a face may be no wider than the gap between the bridge
  // edge and the face edge, so it vanishes exactly as the two become flush.
  float wX = max(tongueHalfWidth(gX, hX), tongueHalfWidth(gY, 2.0 * L - hX));
  float wY = max(tongueHalfWidth(gY, hY), tongueHalfWidth(gX, 2.0 * L - hY));
  float kX = clamp(hX - wX, 0.0, MENISCUS);
  float kY = clamp(hY - wY, 0.0, MENISCUS);
  merged = min(smin(raw, fX, kX), smin(raw, fY, kY));
}

// Fillets every concave corner around grid vertex v, and while the 2x2 around
// it is fused, closes the hole: rounded square -> circle -> border dot ->
// nothing. Growing the fillet radius to GAP makes all four fillets one circle;
// dilating by tau then shrinks it, and must pass GAP + BORDER so the dot of
// border left by a zero-size hole is also gone.
float vertexField(vec2 p, vec2 v, float top, float bottom, float left, float right, float closure, float minE) {
  float c = clamp(closure, 0.0, 1.0) * smoothstep(0.75, 0.98, minE);
  float r = mix(RADIUS, GAP, smoothstep(0.0, 0.35, c));
  float tau = (GAP + BORDER + 1.0) * smoothstep(0.25, 1.0, c);
  float f = min(
    min(roundUnion(top, left, r), roundUnion(top, right, r)),
    min(roundUnion(bottom, left, r), roundUnion(bottom, right, r))
  );
  vec2 w = abs(p - v) - VERTEX_CLIP;
  float clip = length(max(w, 0.0)) + min(max(w.x, w.y), 0.0);
  return max(f - tau, clip);
}

void main() {
  vec2 p = vBoard;
  ivec2 home = ivec2(floor(p / CELL));

  // 3x3 neighbourhood, k = (dy + 1) * 3 + (dx + 1); k = 4 is the home cell.
  vec2 ctr[9];
  float h[9];
  float alpha[9];
  float eR[9];
  float eD[9];
  float closure[9];
  float dF[9];
  float d = BIG;
  for (int k = 0; k < 9; k++) {
    ivec2 c = home + ivec2(k % 3 - 1, k / 3 - 1);
    ctr[k] = (vec2(c) + 0.5) * CELL;
    h[k] = 0.0;
    alpha[k] = 0.0;
    eR[k] = 0.0;
    eD[k] = 0.0;
    closure[k] = 0.0;
    dF[k] = BIG;
    if (!inGrid(c)) continue;
    vec4 t0 = texel(c, 0);
    // A shrinking face decays toward zero without reaching it, and its opacity
    // (roughly scale squared) underflows to zero first. Drop the geometry with
    // it: an invisible speck still pulls D to ~0 and draws its neighbours' glow.
    float hk = t0.y > 0.0 ? HALF * max(t0.x, 0.0) : 0.0;
    h[k] = hk;
    alpha[k] = t0.y;
    eR[k] = t0.z;
    eD[k] = t0.w;
    closure[k] = texel(c, 2).w;
    vec4 bulge = clamp(texel(c, 1), -BULGE_LIMIT, BULGE_LIMIT) * (hk / HALF);
    dF[k] = sdFace(p - ctr[k], hk, bulge);
    d = min(d, dF[k]);
  }

  // Horizontal bridge between (i, j) and (i + 1, j) lives at bH[j * 2 + i];
  // vertical bridge between (i, j) and (i, j + 1) at bV[j * 3 + i].
  float bH[6];
  float bV[6];
  for (int j = 0; j < 3; j++) {
    for (int i = 0; i < 2; i++) {
      int a = j * 3 + i;
      float raw;
      float merged;
      bridge(p - (ctr[a] + vec2(L, 0.0)), h[a], h[a + 1], dF[a], dF[a + 1], eR[a], raw, merged);
      bH[j * 2 + i] = raw;
      d = min(d, merged);
    }
  }
  for (int j = 0; j < 2; j++) {
    for (int i = 0; i < 3; i++) {
      int a = j * 3 + i;
      float raw;
      float merged;
      bridge((p - (ctr[a] + vec2(0.0, L))).yx, h[a], h[a + 3], dF[a], dF[a + 3], eD[a], raw, merged);
      bV[j * 3 + i] = raw;
      d = min(d, merged);
    }
  }

  // The four corners of the home cell; cell a is each corner's top-left.
  for (int j = 0; j < 2; j++) {
    for (int i = 0; i < 2; i++) {
      int a = j * 3 + i;
      float minE = min(min(eR[a], eR[a + 3]), min(eD[a], eD[a + 1]));
      d = min(d, vertexField(
        p, ctr[a] + L,
        bH[j * 2 + i], bH[(j + 1) * 2 + i], bV[j * 3 + i], bV[j * 3 + i + 1],
        closure[a], minE
      ));
    }
  }
${
  PRESS
    ? `
  // Pressed pointer, uPress = (x, y, push px): dilates whatever outline lies
  // near it. Not slope-corrected, so push / PRESS_RADIUS must stay small for
  // the border to keep its weight.
  d -= uPress.z * bump(length(p - uPress.xy) / PRESS_RADIUS);
`
    : ""
}
  // Colour comes from the cell whose square the pixel is in, blended into a
  // neighbour's in proportion to how far the bridge to it has fused, so
  // mixed-style groups get a gradient across each seam, border and fill alike.
  vec2 f = p - vec2(home) * CELL;
  ivec2 side = ivec2(f.x < L ? -1 : 1, f.y < L ? -1 : 1);
  float fuseX = clamp(eR[side.x > 0 ? 4 : 3], 0.0, 1.0);
  float fuseY = clamp(eD[side.y > 0 ? 4 : 1], 0.0, 1.0);
  float wx = (0.5 - 0.5 * smoothstep(0.0, SEAM_GRADIENT, min(f.x, CELL - f.x))) * fuseX;
  float wy = (0.5 - 0.5 * smoothstep(0.0, SEAM_GRADIENT, min(f.y, CELL - f.y))) * fuseY;
  int kx = 4 + side.x;
  int ky = 4 + 3 * side.y;
  ivec2 owners[4] = ivec2[4](home, home + ivec2(side.x, 0), home + ivec2(0, side.y), home + side);
  int ownerK[4] = int[4](4, kx, ky, kx + 3 * side.y);
  float ownerW[4] = float[4]((1.0 - wx) * (1.0 - wy), wx * (1.0 - wy), (1.0 - wx) * wy, wx * wy);
  vec3 border = vec3(0.0);
  vec3 fill = vec3(0.0);
  float cellAlpha = 0.0;
  float wSum = 0.0;
  for (int n = 0; n < 4; n++) {
    float w = ownerW[n] * clamp(alpha[ownerK[n]] * 64.0, 0.0, 1.0);
    if (w <= 0.0) continue;
    border += w * texel(owners[n], 2).rgb;
    fill += w * texel(owners[n], 3).rgb;
    cellAlpha += w * alpha[ownerK[n]];
    wSum += w;
  }
  if (wSum > 0.0) {
    border /= wSum;
    fill /= wSum;
    cellAlpha /= wSum;
  } else {
    // A bulge poking into an empty square takes the nearest block's colour.
    float best = BIG;
    int kb = -1;
    for (int k = 0; k < 9; k++) {
      if (alpha[k] > 0.0 && dF[k] < best) {
        best = dF[k];
        kb = k;
      }
    }
    if (kb >= 0) {
      ivec2 c = home + ivec2(kb % 3 - 1, kb / 3 - 1);
      border = texel(c, 2).rgb;
      fill = texel(c, 3).rgb;
      cellAlpha = alpha[kb];
    }
  }

  // Glow takes the colour of nearby blocks, weighted by how close each is.
  vec4 glow = vec4(0.0);
  float sigma = 0.0;
  float gSum = 0.0;
  for (int k = 0; k < 9; k++) {
    if (alpha[k] <= 0.0) continue;
    ivec2 c = home + ivec2(k % 3 - 1, k / 3 - 1);
    float w = exp(-max(dF[k], 0.0) * 0.25);
    vec4 g3 = texel(c, 3);
    vec4 g4 = texel(c, 4);
    glow += w * vec4(g4.rgb * g3.a, g3.a) * alpha[k];
    sigma += w * g4.a;
    gSum += w;
  }
  vec4 glowOut = vec4(0.0);
  if (gSum > 1e-6) {
    float s = max(sigma / gSum, 0.5);
    // Logistic approximation of a Gaussian-blurred edge, like a canvas shadow.
    float intensity = 1.0 / (1.0 + exp(clamp(1.702 * d / s, -30.0, 30.0)));
    glowOut = (glow / gSum) * intensity;
  }

  // The blends stretch and squeeze D while shapes move, so the edge ramp is
  // sized from D's measured slope per screen pixel rather than assuming 1.
  float slope = clamp(length(vec2(dFdx(d), dFdy(d))), 0.5 * uPx, 4.0 * uPx);
  float w = slope * EDGE_SOFTNESS;
  float outer = 1.0 - smoothstep(-0.5 * w, 0.5 * w, d);
  float inner = 1.0 - smoothstep(-0.5 * w, 0.5 * w, d + BORDER);
  float a = outer * cellAlpha;
  vec4 color = vec4(mix(border, fill, inner) * a, a);
  color += glowOut * (1.0 - a);

  outColor = color;
}
`;

type Resources = {
  program: WebGLProgram;
  texture: WebGLTexture;
  buffer: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  uState: WebGLUniformLocation | null;
  uGrid: WebGLUniformLocation | null;
  uBoard: WebGLUniformLocation | null;
  uPx: WebGLUniformLocation | null;
  uPress: WebGLUniformLocation | null;
};

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("Could not create block shader");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Block shader failed to compile:\n${log}`);
  }
  return shader;
}

function createResources(gl: WebGL2RenderingContext): Resources {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SOURCE);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE);
  const program = gl.createProgram();
  if (!program) {
    throw new Error("Could not create block program");
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.bindAttribLocation(program, 0, "aPos");
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`Block program failed to link:\n${log}`);
  }

  const buffer = gl.createBuffer();
  const vao = gl.createVertexArray();
  const texture = gl.createTexture();
  if (!buffer || !vao || !texture) {
    throw new Error("Could not allocate block GL resources");
  }
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  // One triangle covering the viewport.
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  return {
    program,
    texture,
    buffer,
    vao,
    uState: gl.getUniformLocation(program, "uState"),
    uGrid: gl.getUniformLocation(program, "uGrid"),
    uBoard: gl.getUniformLocation(program, "uBoard"),
    uPx: gl.getUniformLocation(program, "uPx"),
    uPress: gl.getUniformLocation(program, "uPress"),
  };
}

/** Draws a BlockSim with the SDF shader. Throws if WebGL2 or the shader is unavailable. */
export class BlockGLRenderer {
  readonly animated = true;
  private readonly gl: WebGL2RenderingContext;
  private resources: Resources | null;
  private texWidth = 0;
  private texHeight = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onRestored: () => void,
  ) {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl) {
      throw new Error("WebGL2 is unavailable");
    }
    this.gl = gl;
    this.resources = createResources(gl);
    canvas.addEventListener("webglcontextlost", this.handleLost);
    canvas.addEventListener("webglcontextrestored", this.handleRestored);
  }

  draw(sim: BlockSim, _pointer: BoardPointer | null, press: BlockPress) {
    const { gl, canvas } = this;
    const res = this.resources;
    if (!res || gl.isContextLost()) {
      return;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const width = sim.cols * TEXELS_PER_CELL;
    const height = sim.rows;
    if (width === 0 || height === 0) {
      return;
    }

    gl.useProgram(res.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, res.texture);
    const data = sim.pack();
    if (width !== this.texWidth || height !== this.texHeight) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
      this.texWidth = width;
      this.texHeight = height;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.FLOAT, data);
    }

    const boardWidth = sim.cols * CELL;
    const boardHeight = sim.rows * CELL;
    gl.uniform1i(res.uState, 0);
    gl.uniform2i(res.uGrid, sim.cols, sim.rows);
    gl.uniform2f(res.uBoard, boardWidth, boardHeight);
    gl.uniform1f(res.uPx, (boardWidth / canvas.width + boardHeight / canvas.height) / 2);
    if (res.uPress) {
      gl.uniform3f(res.uPress, press.x, press.y, press.push);
    }
    gl.bindVertexArray(res.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  dispose() {
    this.canvas.removeEventListener("webglcontextlost", this.handleLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleRestored);
    const res = this.resources;
    if (res && !this.gl.isContextLost()) {
      this.gl.deleteProgram(res.program);
      this.gl.deleteTexture(res.texture);
      this.gl.deleteBuffer(res.buffer);
      this.gl.deleteVertexArray(res.vao);
    }
    this.resources = null;
  }

  private handleLost = (event: Event) => {
    event.preventDefault();
    this.resources = null;
  };

  private handleRestored = () => {
    this.texWidth = 0;
    this.texHeight = 0;
    try {
      this.resources = createResources(this.gl);
    } catch (error) {
      console.error(error);
      return;
    }
    this.onRestored();
  };
}
