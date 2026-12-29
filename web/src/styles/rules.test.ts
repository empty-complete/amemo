import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { contrast } from "../features/people/passField";

// Правила, общие для всех экранов (web/DESIGN.md): стили частей их не меняют.
const src = resolve(process.cwd(), "src");
const files = (end: string) =>
  readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(end))
    .map((f) => ({ file: f, text: readFileSync(resolve(src, f), "utf8") }));
const bare = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every rule of every sheet: its selector and what is written in it. */
const rules = files(".css").flatMap(({ file, text }) =>
  [...bare(text).matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, name, body]) => ({
    file,
    name: (name ?? "").trim(),
    body: body ?? "",
  })),
);
const where = (bad: typeof rules) => bad.map((r) => `${r.file}: ${r.name}`);

test("type has only two weights, including classes, SVG and canvas labels", () => {
  const weight = /font-weight:\s*(?![46]00\b)\S|font:\s*(?![46]00\b)(?:\d{3}\b|bold)/;
  expect(where(rules.filter((r) => weight.test(r.body) || r.body.includes("antialiased")))).toEqual([]);
  const utility = /\bfont-(?:thin|extralight|light|medium|bold|extrabold|black)\b|font-\[(?![46]00\])\d/;
  const inline = /(?:fontWeight|font-weight)\s*[:=]\s*[{'" ]*(?![46]00\b)(?:\d|bold)/;
  const canvas = /\.font\s*=\s*['"`](?![46]00\b)(?:\d{3}\b|bold)/;
  const bad = files(".tsx").filter(({ text: t }) => utility.test(t) || inline.test(t) || canvas.test(t));
  expect(bad.map(({ file }) => file)).toEqual([]);
});

test("a touch cannot leave the hover background of a row or button behind", () => {
  const shade = /:hover[^{}]*\{[^{}]*background:\s*var\(--(?:quiet|select|hover|surface-)/;
  const mouse = /@media \(hover: hover\) \{[\s\S]*?\n\}/g;
  const bad = files(".css").filter(({ text }) => shade.test(bare(text).replace(mouse, "")));
  expect(bad.map(({ file }) => file)).toEqual([]);
});

test("dark talk lists and their active rows stand above the card, including menus outside the panel", () => {
  const dark = rules.filter((r) => r.file.endsWith("/talk.css") && r.name.includes('[data-theme="dark"]'));
  const list = dark.find((r) => r.name.includes(".tmap__names"));
  for (const menu of [".fmenu--talks", ".fmenu--bubble", ".fmenu--place", ".talk .suggest"])
    expect(list?.name).toContain(menu);
  expect(list?.body).toContain("--overlay: var(--surface-secondary)");
  expect(list?.body).toContain("--quiet: var(--surface-tertiary)");
  expect(list?.body).toContain("--hover: var(--quiet)");
  expect(list?.body).toContain("--select: var(--border)");
  expect(dark.find((r) => r.name.endsWith(".palette__opt[data-focused]"))?.body).toContain("var(--select)");
});

test("the names of the talks end above the opaque ground of «Rename» and «Delete»", () => {
  // a second rule with a bottom of its own once took the line, and the ground with it, down to the last row
  const line = rules.filter(
    (r) =>
      r.file.endsWith("/talk.css") &&
      /(^|[\s;])bottom:/.test(r.body) &&
      r.name.split(",").some((one) => one.trim().endsWith(".fmenu__line")),
  );
  expect(line.map((r) => r.name)).toEqual([".fmenu--talks .fmenu__line"]);
  expect(line[0]?.body).toContain("bottom: calc(2 * var(--row))");
  const ground = rules.find((r) => r.name === ".fmenu--talks .fmenu__line::after");
  expect(ground?.body).toContain("height: calc(2 * var(--row))");
  expect(ground?.body).toContain("background: var(--overlay)");
});

test("around the talk nothing touches: his card is as wide as the field, the map off the scrollbar", () => {
  const of = (name: string) => rules.filter((r) => r.name === name).map((r) => r.body);
  expect(of(".talk__foot")[0]).toContain("padding: var(--s-xs) 2rem 1rem 1rem");
  // with a mouse, then under a finger, where the field has 16 on each side
  const [mouse, finger] = of(".catalyst__note");
  expect(mouse).toContain("margin: var(--s-md) 2rem 0 var(--s-md)");
  expect(finger).toContain("margin-right: var(--s-md)");
  expect(of(".talk__log:has(~ .tmap) .talk__list")[0]).toContain("padding-right: 2rem");
  expect(of(".tmap__strip")[1]).toContain("padding-right: 8px");
  // the buttons of a check end before its first finding begins
  const report = of(".cat-report > :is(.resource-decision, .cat-acts) + .cat-finding")[0];
  expect(report).toContain("margin-top: var(--s-sm)");
});

test("Catalyst floats at rest and while he thinks, only when all motion is on", () => {
  expect(rules.filter((r) => r.body.includes("cr-float")).map((r) => r.name)).toEqual([
    '.cr[data-motion="all"]:is([data-state="idle"], [data-state="thinking"]) .cr__svg',
  ]);
});

test("what a warning fills is yellow in both themes, and its words stay readable", () => {
  const theme = bare(files("styles/theme.css")[0]?.text ?? "");
  const rgb = (hex = "#000000") => {
    const n = Number.parseInt(hex.slice(1), 16);
    return [n >> 16, (n >> 8) & 255, n & 255] as const;
  };
  const all = (name: string) =>
    [...theme.matchAll(new RegExp(`--${name}: (#\\w{6});`, "g"))].map(([, hex]) => rgb(hex));
  const ratio = (a: string, b: string, at = 0) => contrast(all(a)[at] ?? rgb(), all(b)[at] ?? rgb());
  // one yellow for both themes with a dark letter on it; the words have a colour of their own in each
  expect(all("warn-sign")).toHaveLength(1);
  expect(ratio("warn-sign", "warn-sign-ink")).toBeGreaterThan(7);
  for (const at of [0, 1]) expect(ratio("warn", "background", at)).toBeGreaterThan(4.5);
  const sign = rules.find((r) => r.name === '.roundsign[data-tone="warning"]');
  expect(sign?.body).toContain("background: var(--warn-sign)");
  expect(where(rules.filter((r) => /background: var\(--warn(ing)?\)/.test(r.body)))).toEqual([]);
});

test("the app draws its own hints, including on links and buttons", () => {
  const native = /<(?:[a-z][\w-]*|Link|Button)\b(?:[^<>]|=>)*?\stitle\s*=|<title>/;
  const bad = files(".tsx").filter(({ text }) => native.test(text));
  expect(bad.map(({ file }) => file)).toEqual([]);
});

test("a hint stands above a React Aria popover and never takes a press", () => {
  const hint = rules.find((r) => r.name === ".frametip" && r.body.includes("z-index"));
  const level = /z-index:\s*(\d+)/.exec(hint?.body ?? "");
  expect(Number(level?.[1])).toBeGreaterThan(100_000);
  expect(rules.find((r) => r.name === ".icontip")?.body).toContain("pointer-events: none");
});

test("the draft menu at sign-in has a full touch target on a phone", () => {
  const button = rules.find((r) => r.name === ".signin__drafts .iconbtn");
  expect(button?.body).toContain("width: 2.75rem");
  expect(button?.body).toContain("height: 2.75rem");
  expect(button?.body).toContain("flex-shrink: 0");
});

test("a button has the corner of a field; a capsule is only a chip", () => {
  const round = rules.filter((r) => /border-radius:\s*(999px|var\(--am-radius-full\))/.test(r.body));
  expect(round.length).toBeGreaterThan(0);
  // the sign of a hint is a circle; demo.css is the page of samples of the shell
  const own = round.filter((r) => r.file !== "ui/amorph/demo.css" && !/chip|\.pill|infotip/.test(r.name));
  expect(where(own.filter((r) => /(btn|button|navlink)\b/.test(r.name)))).toEqual([]);
});

test("every window is the one of ui/Window: its frame and its width are written once", () => {
  const own = files(".tsx").filter(({ text }) => /<ModalOverlay\b/.test(text));
  expect(own.map((f) => f.file)).toEqual(["ui/Window.tsx"]);
  // the settings are a page of places and the search is a field over its list: neither is a question
  const widths = rules.filter((r) => /\.modal\b/.test(r.name) && /(^|[\s;])width:/.test(r.body));
  expect([...new Set(widths.map((r) => r.file))].sort()).toEqual([
    "features/find/find.css",
    "features/settings/settings.css",
    "ui/window.css",
  ]);
});

test("one of several is chosen in the rows of ui/Radios", () => {
  const own = files(".tsx").filter(({ text }) => /<RadioGroup\b/.test(text));
  expect(own.map((f) => f.file)).toEqual(["ui/Radios.tsx"]);
});

test("a field of several lines has no corner to pull: it grows with its text", () => {
  const resized = rules.filter((r) => /(^|[\s;])(resize|field-sizing):/.test(r.body));
  // the large value of a record is a field of one line, as wide as what stands in it
  const own = resized.filter((r) => r.name !== ".rec__value > input");
  expect(where(own)).toEqual(["styles/app.css: :where(textarea)"]);
});

test("the field and its states are shared by setup and the app, before any lazy page opens", () => {
  const app = readFileSync(resolve(src, "styles/app.css"), "utf8");
  expect(app).toContain('@import "../ui/field.css"');
  const field = rules.filter((r) => r.file === "ui/field.css");
  expect(where(rules.filter((r) => r.name === ".fld"))).toEqual(["ui/field.css: .fld"]);
  for (const state of [":hover", ":focus-visible", "aria-invalid", ":disabled", "[readonly]"])
    expect(
      field.some((r) => r.name.includes(state)),
      state,
    ).toBe(true);
  expect(field.find((r) => r.name === ".fld")?.body).toContain("height: var(--field-height, 30px)");
  const one = field.find((r) => r.name.includes('[rows="1"]'));
  expect(one?.body).toContain("min-height: var(--field-height, 30px)");
});

test("inputs and button fields share a touch height, including the narrower row of a stored record", () => {
  const touch = rules.filter((r) => r.file === "ui/field.css" && r.body.includes("--field-height: 2.75rem"));
  expect(touch.map((r) => r.name)).toEqual([':where([data-w="slim"], [data-room="phone"])', ":root"]);
  const phone = rules.find((r) => r.name === '.rec[data-room="phone"] .facts--edit');
  expect(phone?.body).toContain("--field-height: 2.5rem");
  const cross = rules.find((r) => r.name === ".srcfld > .srcfld__off");
  expect(cross?.body).toContain("top: calc(50% - 0.75rem)");
  expect(cross?.body).toContain("height: 1.5rem");
});

test("the field, including a one-line summary, lines up with its value in reading", () => {
  expect(rules.find((r) => r.name === ".facts--edit")?.body).toContain("--field-height: 1.75rem");
  const field = rules.find((r) => r.name.includes(".facts--edit .fld:not(.fld--inline)"));
  expect(field?.body).toContain("min-height: var(--field-height)");
  expect(field?.body).toContain("padding: 0 0.5625rem");
  const line = rules.find((r) => r.name === ".facts--edit textarea.fld:not(.fld--inline)");
  expect(line?.body).toContain("padding-block: calc((var(--field-height) - 1lh) / 2 - 1px)");
  const cell = rules.find((r) => r.name === ".facts--edit .facts__row > dd");
  expect(cell?.body).toContain("margin-left: -0.625rem");
  expect(cell?.body).toContain("padding-block: 2px");
});

test("property names and values share a quiet field only while the row is idle and valid", () => {
  const quiet = rules.find((r) => r.file === "ui/field.css" && r.name.includes(".kindpage .prop"));
  expect(quiet?.name).toContain(".prop:not(:hover, :focus-within, [data-invalid])");
  expect(quiet?.name).toContain('.fld:not([aria-invalid="true"])');
  expect(quiet?.body).toContain("border-color: transparent");
  expect(quiet?.body).toContain("background: transparent");
});

test("renaming a folder keeps the row height and the focus ring inside the tree", () => {
  const tree = (name: string) => rules.find((r) => r.file === "app/shell/sidebar.css" && r.name === name);
  expect(tree(".fname")?.body).toContain("--field-height: 2.25rem");
  expect(tree('[data-w="slim"] .fname')?.body).toContain("--field-height: 2.75rem");
  expect(tree(".sidebar .fname:focus-visible")?.body).toContain("outline-offset: -2px");
});

test("short fields keep their toolbar or dialog height and take the touch height when set", () => {
  const body = (name: string) => rules.find((r) => r.name === name)?.body;
  expect(body(".signin__box .fld")).toContain("height: var(--field-height, 2rem)");
  expect(body(".fld.pdf__goto")).toContain("height: var(--field-height, 28px)");
  expect(body(".mv__find .fld")).toContain("height: var(--field-height, 2.25rem)");
  expect(body(".talk__who")).toContain("--field-height: 2rem");
  expect(body('[data-w="slim"] .talk__who')).toContain("--field-height: 2.75rem");
});

test("the folders to move to take the height of their rows, and a name in quotes stands close to its words", () => {
  const sheet = rules.filter((r) => r.file === "features/write/move.css");
  const lists = sheet.filter((r) => r.name === ".mv[data-many] .mv__tree").map((r) => r.body.trim());
  expect(lists).toHaveLength(2);
  for (const list of lists) expect(list).not.toMatch(/(?:^|;)\s*height:/);
  expect(lists[0]).toMatch(/min-height: min\(var\(--held, 0px\)/);
  expect(sheet.find((r) => r.name === ".mv__why")?.body).not.toContain("gap");
});

test("the top of a full window of folders leaves room for its buttons, with rows for a finger too", () => {
  const sheet = rules.filter((r) => r.file === "features/write/move.css");
  const rem = (name: string, size: RegExp) =>
    sheet.filter((r) => r.name === name).flatMap((r) => size.exec(r.body)?.slice(1).map(Number) ?? []);
  const lists = rem(".mv[data-many] .mv__tree", /max-height: ([\d.]+)rem/);
  const full = rem(".move-window", /--full: ([\d.]+)rem/);
  // the head, the search and the buttons over and under the list: 180 px, for a finger 212 px
  expect(full.map((all, i) => all - (lists[i] ?? 0))).toEqual([11.25, 13.25]);
  const top = sheet.find((r) => r.name === ".modal-overlay > .move-window:has(.mv[data-many])");
  expect(top?.body).toContain("(100dvh - var(--full)) / 2");
});

test("two buttons under a page opened by a link are of one width on a phone", () => {
  const pair = rules.find((r) => r.name === ".signin__foot:has(> :nth-child(2)) > :is(.button, .pillbtn)");
  expect(pair?.body).toContain("flex: 1 1 0");
  // a word is never cut: a longer pair stands one under the other
  expect(pair?.body).toContain("min-width: max-content");
});

test("a result in the log of Catalyst breaks in the middle on a phone, also as a button", () => {
  const line = rules.find((r) => r.name.startsWith(".catalyst__log "));
  expect(line?.name).toMatch(/:is\(span:first-child, \.setreach\)$/);
  expect(line?.body).toContain("text-wrap: balance");
  const log = files("keeper/Log.tsx").map(({ text }) => text);
  expect(log[0]).toContain('className="setlist catalyst__log"');
});

test("multiline fields keep the space reserved by their form", () => {
  const height = (name: string) => rules.find((r) => r.name === name)?.body;
  expect(height('.cat-ui textarea.fld:not([rows="1"])')).toContain("min-height: 4.5rem");
  expect(height(".refs__text-field")).toContain("min-height: 80px");
  expect(height(".tw-form textarea.fld")).toContain("min-height: 5.5rem");
  expect(height(".st__drafts .fld")).toContain("min-height: 7rem");
});

test("the frame takes no border from the status line: on a phone the line of trouble has one", () => {
  const frame = rules.filter((r) => /\.keeper-status$/.test(r.name));
  expect(frame.length).toBeGreaterThan(0);
  expect(where(frame.filter((r) => /(^|[\s;])border/.test(r.body)))).toEqual([]);
  expect(rules.find((r) => r.name === ".sbar--line")?.body).toContain("border-top: 1px solid");
});

test("the name «amemo» is drawn in one way everywhere", () => {
  const names = files(".tsx")
    .filter(({ file }) => !file.endsWith(".test.tsx"))
    .flatMap(({ file, text }) =>
      // a line of a list of formats («amemo», «Obsidian») is a word like its neighbours
      [...text.matchAll(/<(?!option)\w+([^<>]*)>\s*amemo\s*<\//g)].map(([, how = ""]) => ({ file, how })),
    );
  expect(names.length).toBeGreaterThan(4);
  const other = names.filter(({ how }) => !/className="[^"]*\bbrand\b/.test(how));
  expect(other.map(({ file }) => file)).toEqual([]);
});

test("an animation names keyframes that are there: one without them has no delay either", () => {
  const sheets = files(".css").map(({ text }) => text.replace(/\/\*[\s\S]*?\*\//g, ""));
  const drawn = sheets.flatMap((css) => [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map(([, name]) => name));
  const bad = rules.flatMap(({ file, body }) =>
    [...body.matchAll(/(?<![\w-])animation(?:-name)?:([^;]+)/g)]
      .flatMap(([, list]) => (list ?? "").replace(/\((?:[^()]|\([^()]*\))*\)/g, "").split(","))
      .map((one) => one.trim().split(/\s/)[0] ?? "")
      .filter((name) => name !== "none" && !drawn.includes(name))
      .map((name) => `${file}: ${name}`),
  );
  expect(bad).toEqual([]);
});

test("without motion a line that only shows still fades in, and no other animation has a length", () => {
  const sheet = rules.filter((r) => r.file === "styles/move.css");
  const all = sheet.find((r) => r.name.startsWith(':root[data-move="fade"] *,'));
  expect(all?.body).toContain("animation-duration: var(--fades) !important");
  const property = sheet.find((r) => r.name === "@property --fades");
  expect(property?.body).toContain("inherits: false");
  expect(property?.body).toContain("initial-value: 0ms");
  const own = rules.filter((r) => /--fades:/.test(r.body));
  expect(own.map((r) => r.name.split(",")[0])).toEqual([".shows"]);
});

test("issue lists and filter rows work without opening a review", () => {
  const common = rules.filter((r) => r.file === "styles/app.css");
  expect(common.find((r) => r.name === ".issues")?.body).toContain("display: grid");
  expect(common.find((r) => r.name === ".issues li")?.body).toContain("display: flex");
  expect(common.find((r) => r.name === ".rfilters")?.body).toContain("flex-wrap: wrap");
});
