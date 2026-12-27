// Стили работы команды: со страницей записи (основной кусок) грузится только parts.css — на переменных темы; токены
// оболочки и стили «Нового», формы и видов — в team-work.css, его импортируют только ленивые куски.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const here = (f: string) => readFileSync(resolve(process.cwd(), "src/features/team-work", f), "utf8");

test("страница записи берёт только parts.css, без токенов оболочки", () => {
  expect(here("RecordParts.tsx")).not.toContain("team-work.css");
  expect(here("parts.css")).not.toMatch(/--am-|amorph\.css/);
});

test("у текста записи нет рамки, а полоса и состояние не уводят себя из колонки страницы", () => {
  const css = here("parts.css");
  expect(css).not.toMatch(/\.tw-part\b/);
  const rules = [...css.matchAll(/^\.tw-(?:band|parts) \{[^}]*\}/gm)].map((x) => x[0]);
  expect(rules).toHaveLength(2);
  for (const rule of rules) expect(rule).not.toMatch(/margin(?:-inline)?:/);
});

test("стили «Нового», формы и видов — в ленивых кусках", () => {
  for (const f of ["NewsPage.tsx", "DeviationForm.tsx", "KindsDialog.tsx"])
    expect(here(f)).toContain("team-work.css");
  const css = here("team-work.css");
  expect(css).not.toMatch(/\.tw-part\b|\.tw-chain\b|\.note--superseded/);
});
