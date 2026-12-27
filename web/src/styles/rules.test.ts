import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Правила, общие для всех экранов (web/DESIGN.md): стили частей их не меняют.
const src = resolve(process.cwd(), "src");
const files = (end: string) =>
  readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(end))
    .map((f) => ({ file: f, text: readFileSync(resolve(src, f), "utf8") }));

/** Every rule of every sheet: its selector and what is written in it. */
const rules = files(".css").flatMap(({ file, text }) =>
  [...text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, name, body]) => ({
    file,
    name: (name ?? "").trim(),
    body: body ?? "",
  })),
);
const where = (bad: typeof rules) => bad.map((r) => `${r.file}: ${r.name}`);

test("a button has the corner of a field; a capsule is only a chip", () => {
  const round = rules.filter((r) => /border-radius:\s*(999px|var\(--am-radius-full\))/.test(r.body));
  expect(round.length).toBeGreaterThan(0);
  // the sign of a hint is a circle; demo.css is the page of samples of the shell
  const own = round.filter((r) => r.file !== "ui/amorph/demo.css" && !/chip|\.pill|infotip/.test(r.name));
  expect(where(own.filter((r) => /(btn|button|navlink)\b/.test(r.name)))).toEqual([]);
});

test("every window is the one of ui/Window: its frame and its width are written once", () => {
  const own = files(".tsx").filter(({ text }) => /<ModalOverlay\b/.test(text));
  // the cards of people get their windows in their own part of a20
  expect(own.map((f) => f.file).filter((f) => !f.startsWith("features/people/"))).toEqual(["ui/Window.tsx"]);
  // the settings are a page of places, not a question
  const widths = rules.filter((r) => /\.modal\b/.test(r.name) && /(^|[\s;])width:/.test(r.body));
  expect([...new Set(widths.map((r) => r.file))].sort()).toEqual([
    "features/settings/settings.css",
    "ui/window.css",
  ]);
});

test("one of several is chosen in the rows of ui/Radios", () => {
  const own = files(".tsx").filter(({ text }) => /<RadioGroup\b/.test(text));
  // the choice of a crystal in the migration is redrawn in the part that owns its screen
  expect(own.map((f) => f.file).filter((f) => f !== "features/crystals/MigrationFlow.tsx")).toEqual([
    "ui/Radios.tsx",
  ]);
});

test("a field of several lines has no corner to pull: it grows with its text", () => {
  const resized = rules.filter((r) => /(^|[\s;])(resize|field-sizing):/.test(r.body));
  expect(where(resized)).toEqual(["styles/app.css: :where(textarea)"]);
});
