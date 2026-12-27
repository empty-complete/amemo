// One soft wave that leaves a box by its own outline: the distance to a rounded rectangle, a front that grows out
// from it and a fading band around the front. One full-area triangle, no textures, nothing read back from the page.

const VERTEX = `#version 300 es
in vec2 at;
void main() { gl_Position = vec4(at, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uSize;    // the area, CSS px
uniform float uScale;  // canvas px per CSS px
uniform vec4 uBox;     // the field: centre and half size
uniform float uCorner;
uniform float uFront;  // how far the front has gone from the outline
uniform vec2 uReach;   // the band ahead of the front and behind it
uniform vec2 uForce;   // the band and the thin line on the front
uniform float uTime;
uniform vec3 uInk;
out vec4 colour;

float outline(vec2 p, vec2 half_, float r) {
  vec2 q = abs(p) - half_ + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
// a wide faint gradient shows steps on 8 bits: half a step of noise hides them
float dither(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5; }

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uScale - gl_FragCoord.y) / uScale - uBox.xy;
  float d = outline(p, uBox.zw, uCorner);
  float turn = atan(p.y, p.x);
  float sway = 0.62 * sin(2.0 * turn + uTime * 1.1) + 0.38 * sin(3.0 * turn - uTime * 1.5 + 1.7);
  float x = d - uFront * (1.0 + 0.035 * sway);
  float k = x / (x > 0.0 ? uReach.x : uReach.y);
  float a = uForce.x * exp(-k * k) * smoothstep(-1.0, 1.0, d);
  a += uForce.y * exp(-x * x * 0.5) * smoothstep(-1.5, 0.0, d);
  a = clamp(a + dither(gl_FragCoord.xy) / 255.0 * step(0.0005, a), 0.0, 1.0);
  colour = vec4(uInk * a, a);
}`;

const UNIFORMS = [
  "uSize",
  "uScale",
  "uBox",
  "uCorner",
  "uFront",
  "uReach",
  "uForce",
  "uTime",
  "uInk",
] as const;
type Uniform = (typeof UNIFORMS)[number];

const LIGHT_INK: [number, number, number] = [0.16, 0.15, 0.13];
const DARK_INK: [number, number, number] = [0.96, 0.95, 0.92];

/** The most pixels one frame paints: a soft wave needs no more on a 4K window. */
const MAX_PIXELS = 3_500_000;

/** Where the front is and how strong it is at `at`, 0–1 of the run. */
export function waveAt(at: number, far: number, dark: boolean) {
  const p = Math.min(1, Math.max(0, at));
  const grow = Math.min(1, p / 0.5);
  return {
    front: far * (1 - (1 - p) ** 1.9),
    ahead: 14 + 34 * grow,
    behind: 22 + 88 * grow,
    band: (dark ? 0.17 : 0.13) * (1 - p) ** 1.25 * Math.min(1, p / 0.03),
    line: (dark ? 0.4 : 0.22) * Math.max(0, 1 - p / 0.3) ** 2,
  };
}

export class FieldWave {
  private readonly canvas = document.createElement("canvas");
  private readonly gl: WebGL2RenderingContext;
  private readonly at = {} as Record<Uniform, WebGLUniformLocation | null>;
  private size = { w: 1, h: 1, scale: 1 };
  private box: [number, number, number, number] = [0, 0, 0, 0];
  private corner = 0;
  private far = 0;
  private dark = false;

  constructor() {
    const gl = this.canvas.getContext("webgl2", { alpha: true, antialias: false });
    if (!gl) throw new Error("no WebGL2");
    this.gl = gl;
    this.canvas.dataset.saveWave = "";
    this.canvas.setAttribute("aria-hidden", "true");
    const program = gl.createProgram();
    const add = (kind: number, source: string) => {
      const shader = gl.createShader(kind);
      if (!shader) throw new Error("no shader");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    };
    add(gl.VERTEX_SHADER, VERTEX);
    add(gl.FRAGMENT_SHADER, FRAGMENT);
    gl.bindAttribLocation(program, 0, "at");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(program) ?? "no program");
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram is no React hook
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    // one triangle larger than the area covers it without a seam
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (const name of UNIFORMS) this.at[name] = gl.getUniformLocation(program, name);
  }

  get lost(): boolean {
    return this.gl.isContextLost();
  }

  /** Lays the canvas over the part of `root` in view and reads the outline of `field`. */
  aim(root: HTMLElement, field: HTMLElement, dark: boolean) {
    const area = root.getBoundingClientRect();
    // on a phone the page itself scrolls and the work area is taller than the window
    const left = Math.max(0, area.left);
    const top = Math.max(0, area.top);
    const w = Math.max(1, Math.min(window.innerWidth, area.right) - left);
    const h = Math.max(1, Math.min(window.innerHeight, area.bottom) - top);
    const scale = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(MAX_PIXELS / (w * h)));
    this.size = { w, h, scale };
    this.canvas.width = Math.round(w * scale);
    this.canvas.height = Math.round(h * scale);
    const place = `left:${left}px;top:${top}px;width:${w}px;height:${h}px`;
    this.canvas.style.cssText = `position:fixed;pointer-events:none;${place}`;

    const from = field.getBoundingClientRect();
    const halfW = from.width / 2;
    const halfH = from.height / 2;
    const x = from.left - left + halfW;
    const y = from.top - top + halfH;
    this.box = [x, y, halfW, halfH];
    const radius = Number.parseFloat(getComputedStyle(field).borderTopLeftRadius) || 0;
    this.corner = Math.min(radius, halfW, halfH);
    // to the farthest corner, and on until the band behind the front is out of sight
    const farX = Math.max(0, Math.max(x, w - x) - halfW);
    const farY = Math.max(0, Math.max(y, h - y) - halfH);
    this.far = Math.hypot(farX, farY) + 120;
    this.dark = dark;
    root.append(this.canvas);
  }

  draw(at: number) {
    const { gl, at: u, size } = this;
    const now = waveAt(at, this.far, this.dark);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(u.uSize, size.w, size.h);
    gl.uniform1f(u.uScale, size.scale);
    gl.uniform4f(u.uBox, ...this.box);
    gl.uniform1f(u.uCorner, this.corner);
    gl.uniform1f(u.uFront, now.front);
    gl.uniform2f(u.uReach, now.ahead, now.behind);
    gl.uniform2f(u.uForce, now.band, now.line);
    gl.uniform1f(u.uTime, at * 1.6);
    gl.uniform3f(u.uInk, ...(this.dark ? DARK_INK : LIGHT_INK));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Takes the canvas off the page; the compiled shader stays for the next wave. */
  leave() {
    this.canvas.remove();
  }

  free() {
    this.leave();
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
