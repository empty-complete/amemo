// Стили работы команды: parts.css (полоса) — на переменных темы; токены оболочки и стили «Нового», формы и видов — в
// team-work.css, его импортируют только ленивые куски.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const here = (f: string) => readFileSync(resolve(process.cwd(), "src/features/team-work", f), "utf8");

test("полоса — без токенов оболочки и не уводит себя из колонки страницы", () => {
  const css = here("parts.css");
  expect(css).not.toMatch(/--am-|amorph\.css/);
  const band = css.match(/^\.tw-band \{[^}]*\}/m)?.[0];
  expect(band).toBeDefined();
  expect(band).not.toMatch(/margin(?:-inline)?:/);
});

test("стили «Нового», формы и видов — в ленивых кусках", () => {
  for (const f of ["DeviationForm.tsx", "KindsDialog.tsx"]) expect(here(f)).toContain("team-work.css");
  const css = here("team-work.css");
  expect(css).not.toMatch(/\.tw-band\b/);
});

test("форма стоит по сетке новой записи, после места до неё 24, «Вписать текстом» под словами поля", () => {
  const css = here("team-work.css");
  expect(css).toMatch(/\.tw-form \{[^}]*margin-top: var\(--s-lg\)/);
  expect(css).toMatch(/\.tw-form \.uifield \{[^}]*grid-template-columns: var\(--name\) minmax\(0, 1fr\)/);
  expect(css).toMatch(/\.tw-form \{[^}]*--name: calc\(var\(--word\)/);
  expect(css).toMatch(/\.tw-form__switch \{[^}]*justify-self: start;[^}]*padding-inline-start: 0/);
});
