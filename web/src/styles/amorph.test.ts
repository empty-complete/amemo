import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Значения спецификации (2026-12-14-amemo-amorphous-shell-design.md, «Значения» и «Цвет») — в переменных CSS.
const css = readFileSync(resolve(process.cwd(), "src/styles/amorph.css"), "utf8");
const themeCss = readFileSync(resolve(process.cwd(), "src/styles/amorph-theme.css"), "utf8");
const block = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, `нет блока ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

test("rounding and spacing follow one scale, plus the capsule", () => {
  for (const n of [4, 8, 12, 16, 20, 28, 32, 48]) {
    expect(css).toContain(`--am-radius-${n}: ${n}px;`);
    expect(css).toContain(`--am-space-${n}: ${n}px;`);
  }
  expect(css).toContain("--am-radius-full: 9999px;");
});

test("the frame: edge 10, content window radius 24, concave join radius 20", () => {
  expect(css).toContain("--am-frame-thickness: 10px;");
  expect(css).toContain("--am-window-radius: 24px;");
  expect(css).toContain("--am-join-radius: 20px;");
});

test("durations and curves of effects and shape", () => {
  for (const [name, ms] of [
    ["effects-fast", 150],
    ["effects", 200],
    ["effects-slow", 300],
    ["shape-fast", 350],
    ["shape", 500],
    ["shape-slow", 650],
  ] as const)
    expect(css).toContain(`--am-dur-${name}: ${ms}ms;`);
  expect(css).toContain("--am-ease-shape: cubic-bezier(0.38, 1.21, 0.22, 1);");
  expect(css).toContain("--am-ease-shape-fast: cubic-bezier(0.42, 1.67, 0.21, 0.9);");
  expect(css).toContain("--am-ease-shape-slow: cubic-bezier(0.39, 1.29, 0.35, 0.98);");
  expect(css).toContain("--am-ease-effects: cubic-bezier(0.34, 0.8, 0.34, 1);");
  expect(css).toContain("--am-ease-standard: cubic-bezier(0.2, 0, 0, 1);");
  expect(css).toContain("--am-state-hover: 0.08;");
  expect(css).toContain("--am-state-press: 0.1;");
});

test("surface roles exist in both themes; the content window is one step from the frame", () => {
  const light = block(':root,\n[data-theme="light"]');
  const dark = block('[data-theme="dark"]');
  for (const role of ["surface", "surface-container-low", "surface-container", "surface-container-high"]) {
    expect(light).toMatch(new RegExp(`--am-${role}: #[0-9a-f]{6};`));
    expect(dark).toMatch(new RegExp(`--am-${role}: #[0-9a-f]{6};`));
  }
  const lum = (b: string, role: string) => {
    const hex = (b.match(new RegExp(`--am-${role}: #([0-9a-f]{6});`)) as RegExpMatchArray)[1] as string;
    return (
      Number.parseInt(hex.slice(0, 2), 16) +
      Number.parseInt(hex.slice(2, 4), 16) +
      Number.parseInt(hex.slice(4), 16)
    );
  };
  // светлая: окно темнее рамки; тёмная: светлее
  expect(lum(light, "surface-container-low")).toBeLessThan(lum(light, "surface"));
  expect(lum(dark, "surface-container-low")).toBeGreaterThan(lum(dark, "surface"));
  for (const role of ["on-surface", "on-surface-variant", "outline", "primary", "on-primary", "error"])
    expect(light).toContain(`--am-${role}: var(`);
});

test("Tailwind utilities map to the same values under the am- prefix only", () => {
  const theme = themeCss.slice(themeCss.indexOf("@theme inline {"));
  expect(theme).toContain("--radius-am-16: var(--am-radius-16);");
  expect(theme).toContain("--ease-am-shape: var(--am-ease-shape);");
  expect(theme).toContain("--color-am-surface: var(--am-surface);");
  // ни одного имени без префикса: умолчания Tailwind и тема HeroUI не меняются
  for (const m of theme.matchAll(/^\s+--([a-z]+)-([a-z0-9-]+):/gm)) expect(m[2]).toMatch(/^am-/);
});

test("the app stylesheet maps the utilities; the values come with the shell components", () => {
  const app = readFileSync(resolve(process.cwd(), "src/styles/app.css"), "utf8");
  expect(app.indexOf('@import "./amorph-theme.css";')).toBeGreaterThan(app.indexOf('@import "./theme.css";'));
  expect(app).not.toContain('@import "./amorph.css";');
  const shell = readFileSync(resolve(process.cwd(), "src/ui/amorph/Shell.tsx"), "utf8");
  expect(shell).toContain('import "../../styles/amorph.css";');
});
