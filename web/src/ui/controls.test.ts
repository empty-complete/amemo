// No new native control in the application screens: a select, a disclosure, a checkbox and a file input are the
// shared ones of ui/ (Select, Fold, Check, FileButton). A file that still has one is listed below with its reason.
const found = import.meta.glob<string>(["../**/*.tsx", "!../**/*.test.tsx", "!../test/**"], {
  eager: true,
  query: "?raw",
  import: "default",
});
/** Keys from src/ (a file of ui/ may come as «./Select.tsx»). */
const sources: Record<string, string> = Object.fromEntries(
  Object.entries(found).map(([k, v]) => [k.replace(/^\.\//, "../ui/"), v]),
);

/** The shared controls themselves, and the old filter pill that still wraps a native select. */
const SHARED = new Set([
  "../ui/Select.tsx",
  "../ui/Fold.tsx",
  "../ui/Check.tsx",
  "../ui/FileButton.tsx",
  "../ui/PillSelect.tsx",
]);

/** Files that keep a native control on purpose. */
const KEEP: Record<string, string> = {
  "../features/settings/Row.tsx": "the settings switch: a checkbox with role switch, drawn by settings.css",
  "../features/records/RecordList.tsx":
    "the row selection box: Shift with a click picks a range, which React Aria does not pass",
  "../features/drafts/DraftsPage.tsx": "the row selection box of the same rows (records.css .row__chk)",
  "../setup/Wizard.tsx": "the setup window is its own small bundle without React Aria",
};

/** Files of the Catalyst: part B of the interface pass changes them and empties this list. */
const PART_B = [
  "../features/chat/",
  "../features/keeper/",
  "../features/team/",
  "../features/crystals/OntologyWizard.tsx",
  "../features/crystals/OntologyImpact.tsx",
  "../features/home/HomeMap.tsx",
];

const NATIVE: [string, RegExp][] = [
  ["select", /<select\b/],
  ["details", /<details\b/],
  ["checkbox", /type="checkbox"/],
];
/** A file input is ours when it is hidden under the app's own button. */
const visibleFile = (text: string) =>
  [...text.matchAll(/<input\b[^>]*?type="file"[^>]*?>/gs)].some((m) => !/\bhidden\b/.test(m[0]));

test("no native select, disclosure, checkbox or visible file input outside the shared controls", () => {
  const files = Object.keys(sources);
  expect(files.length).toBeGreaterThan(100);
  const hits = files
    .filter((f) => !SHARED.has(f) && !(f in KEEP) && !PART_B.some((p) => f.startsWith(p)))
    .flatMap((f) => {
      const text = sources[f] ?? "";
      const found = NATIVE.filter(([, re]) => re.test(text)).map(([name]) => name);
      if (visibleFile(text)) found.push("file");
      return found.map((name) => `${f}: ${name}`);
    });
  expect(hits).toEqual([]);
});

test("every kept file still has the control it is kept for", () => {
  for (const f of Object.keys(KEEP)) expect(sources[f], f).toMatch(/<select\b|<details\b|type="checkbox"/);
});
