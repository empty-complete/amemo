// Обвязка полного вида: один холст WebGL2 на всё приложение (план, §5). Кто занял холст — тот рисует; второй
// большой кристалл получает упрощённый вид. Цикл кадров с ограничением частоты, остановка вне экрана,
// отпускание контекста при размонтировании, замер времени кадра.
import { FILL, GIRDLE_Y, LIGHT, PITCH, planeArray } from "../geometry";
import { FRAGMENT, VERTEX } from "./shader";

export type Rgb = [number, number, number];
export type GlassParams = {
  glow: number;
  /** Оборотов в секунду. */
  spin: number;
  swirl: number;
  tone: Rgb;
  glass: Rgb;
  bg: Rgb;
  rim: Rgb;
  dark: boolean;
  /** Кадров в секунду, когда ничто не меняется: 60 в работе, 30 в покое, 0 — только по изменению. */
  fps: number;
  /** Одна вспышка при входе в состояние («готово»). */
  flash: boolean;
};

/** Вспышка: подъём и спад за FLASH_S, одна. */
const FLASH_S = 0.7;
const flashAt = (s: number) => (s < 0 || s > FLASH_S ? 0 : Math.sin((Math.PI * s) / FLASH_S) ** 2);

export type Glass = {
  set(p: GlassParams): void;
  /** Поворот к указателю, радианы (уже ограничен 10°). */
  turn(x: number, y: number): void;
  /** Один неподвижный кадр в момент t секунд — для снимков. */
  still(t: number): void;
  release(): void;
};

export type FrameStats = { frames: number; cpuMeanMs: number; cpuP95Ms: number; gpuMeanMs: number | null };

let owner: object | null = null;

const lin = (c: Rgb): Rgb => c.map((v) => (v / 255) ** 2.2) as Rgb;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const s = gl.createShader(type);
  if (!s) throw new Error("crystal: no shader");
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost())
    throw new Error(`crystal: shader: ${gl.getShaderInfoLog(s)}`);
  return s;
}

/**
 * Занять общий холст для `host`. null — холст занят другим кристаллом (тогда упрощённый вид).
 * Ошибка сборки шейдера выбрасывается; потеря контекста — `onLost`.
 */
export function acquire(
  host: HTMLElement,
  size: number,
  onLost: () => void,
  measure?: (s: FrameStats) => void,
): Glass | null {
  if (owner) return null;
  const me = {};
  const canvas = document.createElement("canvas");
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = canvas.height = Math.round(size * dpr);
  const ctx = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
  });
  if (!ctx) return null;
  const gl: WebGL2RenderingContext = ctx;
  owner = me;

  let program: WebGLProgram | null = null;
  try {
    const p = gl.createProgram();
    if (!p) throw new Error("crystal: no program");
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.bindAttribLocation(p, 0, "aPos");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(`crystal: link: ${gl.getProgramInfoLog(p)}`);
    program = p;
  } catch (e) {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    owner = null;
    throw e;
  }
  // biome-ignore lint/correctness/useHookAtTopLevel: это вызов WebGL, а не хук React
  gl.useProgram(program);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  // один треугольник на всю рамку
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const u = (name: string) => gl.getUniformLocation(program, name);
  const U = {
    planes: u("uPlanes"),
    res: u("uRes"),
    fill: u("uFill"),
    pitch: u("uPitch"),
    yaw: u("uYaw"),
    turn: u("uTurn"),
    glow: u("uGlow"),
    swirl: u("uSwirl"),
    time: u("uTime"),
    dark: u("uDark"),
    tone: u("uTone"),
    glass: u("uGlass"),
    bg: u("uBg"),
    rim: u("uRim"),
    light: u("uLight"),
    coreY: u("uCoreY"),
  };
  gl.uniform4fv(U.planes, planeArray());
  gl.uniform2f(U.res, canvas.width, canvas.height);
  gl.uniform1f(U.fill, FILL);
  gl.uniform1f(U.pitch, PITCH);
  gl.uniform3f(U.light, ...LIGHT);
  gl.uniform1f(U.coreY, GIRDLE_Y + 0.05);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0, 0, 0, 0);
  host.appendChild(canvas);

  const lost = (e: Event) => {
    e.preventDefault();
    stop();
    onLost();
  };
  canvas.addEventListener("webglcontextlost", lost);

  // текущее и целевое: переходы между состояниями — плавно, за ~400 мс
  let target: GlassParams | null = null;
  const cur = { glow: 0, spin: 0, swirl: 0, tone: [0, 0, 0] as Rgb, turnX: 0, turnY: 0 };
  const aim = { turnX: 0, turnY: 0 };
  let yaw = 0;
  let last = 0;
  let lastDraw = 0;
  let raf = 0;
  let onScreen = true;
  let first = true;
  let flashStart = -1;

  const timer = gl.getExtension("EXT_disjoint_timer_query_webgl2") as {
    TIME_ELAPSED_EXT: number;
    GPU_DISJOINT_EXT: number;
  } | null;
  const cpu: number[] = [];
  const gpu: number[] = [];
  const queries: WebGLQuery[] = [];

  function draw(time: number) {
    if (!target || gl.isContextLost()) return;
    const t0 = performance.now();
    let q: WebGLQuery | null = null;
    if (measure && timer && cpu.length < 120) {
      q = gl.createQuery();
      if (q) gl.beginQuery(timer.TIME_ELAPSED_EXT, q);
    }
    gl.uniform1f(U.yaw, yaw);
    gl.uniform2f(U.turn, cur.turnX, cur.turnY);
    const f = flashStart >= 0 ? flashAt(time - flashStart) : 0;
    gl.uniform1f(U.glow, Math.min(1.6, cur.glow + 0.7 * f));
    gl.uniform1f(U.swirl, cur.swirl);
    gl.uniform1f(U.time, time);
    gl.uniform1f(U.dark, target.dark ? 1 : 0);
    gl.uniform3f(U.tone, ...lin(cur.tone));
    gl.uniform3f(U.glass, ...lin(target.glass));
    gl.uniform3f(U.bg, ...lin(target.bg));
    gl.uniform3f(U.rim, ...lin(target.rim));
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (q && timer) {
      gl.endQuery(timer.TIME_ELAPSED_EXT);
      queries.push(q);
    }
    if (measure && cpu.length < 120) {
      gl.finish();
      cpu.push(performance.now() - t0);
      if (cpu.length === 120) report();
    }
  }

  function report() {
    if (!measure) return;
    const settle = () => {
      for (let i = queries.length - 1; i >= 0; i--) {
        const q = queries[i] as WebGLQuery;
        if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
          if (!gl.getParameter(timer?.GPU_DISJOINT_EXT ?? 0))
            gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
          gl.deleteQuery(q);
          queries.splice(i, 1);
        }
      }
      if (queries.length && performance.now() - started < 5000) {
        setTimeout(settle, 50);
        return;
      }
      const sorted = [...cpu].sort((a, b) => a - b);
      measure({
        frames: cpu.length,
        cpuMeanMs: cpu.reduce((s, x) => s + x, 0) / cpu.length,
        cpuP95Ms: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
        gpuMeanMs: gpu.length ? gpu.reduce((s, x) => s + x, 0) / gpu.length : null,
      });
    };
    const started = performance.now();
    settle();
  }

  function approach(dt: number) {
    if (!target) return false;
    const k = first ? 1 : 1 - Math.exp(-dt / 0.13);
    const kTurn = 1 - Math.exp(-dt / 0.25);
    first = false;
    let moving = false;
    const step = (a: number, b: number, kk = k) => {
      const next = a + (b - a) * kk;
      if (Math.abs(next - b) > 1e-3) moving = true;
      return Math.abs(next - b) > 1e-4 ? next : b;
    };
    cur.glow = step(cur.glow, target.glow);
    cur.spin = step(cur.spin, target.spin);
    cur.swirl = step(cur.swirl, target.swirl);
    cur.tone = cur.tone.map((c, i) => step(c, target?.tone[i] ?? c)) as Rgb;
    cur.turnX = step(cur.turnX, aim.turnX, kTurn);
    cur.turnY = step(cur.turnY, aim.turnY, kTurn);
    return moving;
  }

  function tick(now: number) {
    raf = 0;
    if (!target || !onScreen) return;
    const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
    last = now;
    yaw += dt * cur.spin * Math.PI * 2;
    const flashing = flashStart >= 0 && now / 1000 - flashStart < FLASH_S + 0.05;
    const moving = approach(dt) || flashing;
    const fps = moving || measure ? 60 : target.fps;
    const due = fps > 0 && now - lastDraw >= 1000 / fps - 2;
    if (moving || due || lastDraw === 0) {
      draw(now / 1000);
      lastDraw = now;
    }
    // покой без движения и без вращения — цикл засыпает до следующего изменения
    if (moving || fps > 0 || cur.spin > 0) raf = requestAnimationFrame(tick);
  }

  // неподвижный кадр (снимки) не оживает ни от смены видимости, ни от указателя
  let frozen = false;
  function wake() {
    if (!raf && !frozen && onScreen && target) {
      last = 0;
      raf = requestAnimationFrame(tick);
    }
  }
  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  const io =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          onScreen = entries.some((e) => e.isIntersecting);
          if (onScreen) wake();
          else stop();
        })
      : null;
  io?.observe(host);

  return {
    set(p) {
      if (p.flash && !target?.flash) flashStart = performance.now() / 1000;
      target = p;
      wake();
    },
    turn(x, y) {
      aim.turnX = x;
      aim.turnY = y;
      wake();
    },
    still(t) {
      frozen = true;
      stop();
      if (!target) return;
      first = true;
      approach(0);
      yaw = t * target.spin * Math.PI * 2;
      // в неподвижном кадре вспышка «готово» — на подъёме, как у упрощённого вида
      flashStart = target.flash ? t - 0.25 : -1;
      draw(t);
    },
    release() {
      stop();
      io?.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
      if (owner === me) owner = null;
    },
  };
}

/** Холст занят (для проверок). */
export const glassBusy = () => owner !== null;
