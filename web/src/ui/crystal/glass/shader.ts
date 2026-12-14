// Шейдер полного вида (план, §5). Форма — пересечение луча с выпуклым многогранником из 12 плоскостей
// (max(n·p − h) — описание расстоянием, вычисленное точно, без шагов). Те же плоскости, что у значка SVG.

export const VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

export const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform vec4 uPlanes[12];
uniform vec2 uRes;
uniform float uFill;
uniform float uPitch;
uniform float uYaw;
uniform vec2 uTurn;
uniform float uGlow;
uniform float uSwirl;
uniform float uTime;
uniform float uDark;
uniform vec3 uTone;
uniform vec3 uGlass;
uniform vec3 uBg;
uniform vec3 uRim;
uniform vec3 uLight;
uniform float uCoreY;

mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
// поворот вокруг Y так же, как vertices(yaw) в geometry.ts: угол растёт от X к Z
mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c); }

// мир → камера и обратно
mat3 toView() { return rotX(uPitch + uTurn.y) * rotY(uYaw + uTurn.x); }

bool enter(vec3 ro, vec3 rd, out float t0, out int i0) {
  t0 = -1e9; float t1 = 1e9; i0 = 0;
  for (int i = 0; i < 12; i++) {
    vec3 n = uPlanes[i].xyz;
    float dn = dot(n, rd);
    float dist = uPlanes[i].w - dot(n, ro);
    if (abs(dn) < 1e-6) { if (dist < 0.0) return false; continue; }
    float t = dist / dn;
    if (dn < 0.0) { if (t > t0) { t0 = t; i0 = i; } }
    else { t1 = min(t1, t); }
  }
  return t0 < t1;
}

float leave(vec3 p, vec3 rd, out int i1) {
  float t1 = 1e9; i1 = 0;
  for (int i = 0; i < 12; i++) {
    vec3 n = uPlanes[i].xyz;
    float dn = dot(n, rd);
    if (dn > 1e-6) {
      float t = (uPlanes[i].w - dot(n, p)) / dn;
      if (t < t1) { t1 = t; i1 = i; }
    }
  }
  return max(t1, 0.0);
}

// мягкая «студия»: небо светлее земли, софтбокс по направлению света, слабый контровой свет цвета кристалла
vec3 env(vec3 d) {
  float up = d.y * 0.5 + 0.5;
  vec3 c = mix(uBg * 0.7, mix(uBg, vec3(1.0), 0.28 + 0.2 * uDark), up);
  float box = smoothstep(0.84, 0.97, dot(d, uLight));
  c += vec3(1.0) * box * 1.5;
  c += uTone * smoothstep(0.62, 0.95, dot(d, normalize(vec3(0.75, 0.05, -0.65)))) * 0.55;
  return c;
}

// то, что видно сквозь стекло: фон темы с лёгким градиентом (преломление настоящего фона — шаг 3)
vec3 backdrop(vec3 d) {
  return mix(uBg * (0.86 + 0.1 * uDark), uBg * 1.06 + 0.03, d.y * 0.5 + 0.5);
}

vec4 shade(vec2 px) {
  // y вверх, как в geometry.ts
  vec2 q = (px / uRes - 0.5) / uFill;
  mat3 V = toView();
  mat3 Vi = transpose(V);
  vec3 ro = Vi * vec3(q, 3.0);
  vec3 rd = Vi * vec3(0.0, 0.0, -1.0);
  float t0; int i0;
  if (!enter(ro, rd, t0, i0)) return vec4(0.0);
  vec3 p = ro + rd * t0;
  vec3 n = uPlanes[i0].xyz;
  vec3 nv = V * n;
  vec3 v = vec3(0.0, 0.0, 1.0);
  float cosi = max(dot(nv, v), 0.0);
  float F = 0.06 + 0.94 * pow(1.0 - cosi, 5.0);

  // внутрь, до выхода
  vec3 rIn = refract(rd, n, 1.0 / 1.45);
  int i1;
  float len = leave(p, rIn, i1);
  vec3 pOut = p + rIn * len;
  vec3 nOut = uPlanes[i1].xyz;
  vec3 rOut = refract(rIn, -nOut, 1.45);
  float tir = 0.0;
  if (dot(rOut, rOut) < 1e-4) { rOut = reflect(rIn, -nOut); tir = 1.0; }
  vec3 trans = mix(backdrop(V * rOut), env(V * rOut), 0.35 + 0.4 * tir);
  // поглощение стекла по длине пути
  trans *= mix(vec3(1.0), uGlass, 1.0 - exp(-len * 2.4));

  // внутренний свет: гауссиана от расстояния отрезка внутри до ядра
  vec3 c = vec3(0.0, uCoreY, 0.0);
  vec3 seg = pOut - p;
  float h = clamp(dot(c - p, seg) / max(dot(seg, seg), 1e-6), 0.0, 1.0);
  vec3 cp = p + seg * h;
  float d = length(cp - c);
  float swirl = 1.0 + uSwirl * 0.55 * sin(3.0 * atan(cp.z, cp.x) - uTime * 2.4 + cp.y * 7.0);
  float g = exp(-d * d / 0.022) * (0.55 + 0.6 * len) * swirl;
  vec3 light = uTone * g * uGlow * 1.7 + mix(uTone, vec3(1.0), 0.6) * exp(-d * d / 0.004) * uGlow * 0.9;

  vec3 col = trans + light;
  vec3 rv = reflect(-v, nv);
  col = mix(col, env(rv), F);
  // резкий блик от софтбокса
  col += vec3(1.0) * pow(max(dot(rv, uLight), 0.0), 90.0) * 1.4;

  // рёбра: точка входа близка ко второй плоскости
  float e = 1e9;
  for (int i = 0; i < 12; i++) {
    if (i == i0) continue;
    e = min(e, abs(dot(uPlanes[i].xyz, p) - uPlanes[i].w));
  }
  float pix = 1.0 / (uRes.y * uFill);
  float line = 1.0 - smoothstep(0.35 * pix, 1.6 * pix, e);
  col = mix(col, mix(uRim, vec3(1.0), 0.55 + 0.45 * uDark), line * 0.32);
  // кромка: в светлой теме темнее, чтобы кристалл не терялся на бумаге
  float rim = pow(1.0 - cosi, 2.0);
  col = mix(col, uRim, rim * (0.55 - 0.4 * uDark));
  return vec4(col, 1.0);
}

void main() {
  vec2 px = (vUv * 0.5 + 0.5) * uRes;
  // четыре отсчёта на пиксель, повёрнутая решётка: гладкий край без ступенек
  vec4 acc = shade(px + vec2(0.125, 0.375)) + shade(px + vec2(-0.375, 0.125))
           + shade(px + vec2(0.375, -0.125)) + shade(px + vec2(-0.125, -0.375));
  acc *= 0.25;
  // в sRGB; альфа предумножена
  vec3 srgb = pow(max(acc.rgb / max(acc.a, 1e-4), 0.0), vec3(1.0 / 2.2));
  outColor = vec4(srgb * acc.a, acc.a);
}`;
