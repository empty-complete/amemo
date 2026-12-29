// No new native control in the application screens: a select, a disclosure, a checkbox, a radio, a day and a file
// input are the shared ones of ui/ (Select, Fold, Check, Radios, DayField, FileButton). A file that still has one is
// listed below with its reason.
const found = import.meta.glob<string>(["../**/*.tsx", "!../**/*.test.tsx", "!../test/**"], {
  eager: true,
  query: "?raw",
  import: "default",
});
/** Keys from src/ (a file of ui/ may come as «./Select.tsx»). */
const sources: Record<string, string> = Object.fromEntries(
  Object.entries(found).map(([k, v]) => [k.replace(/^\.\//, "../ui/"), v]),
);

/** The shared controls themselves. */
const SHARED = new Set(["../ui/Select.tsx", "../ui/Fold.tsx", "../ui/Check.tsx", "../ui/FileButton.tsx"]);

/** Files that keep a native control on purpose. */
const KEEP: Record<string, string> = {
  "../features/settings/Row.tsx": "the settings switch: a checkbox with role switch, drawn by settings.css",
  "../ui/RowGrid.tsx": "the same box of the shared rows: Shift with a click picks a range",
  "../setup/Wizard.tsx": "the setup window is its own small bundle without React Aria",
};

const NATIVE: [string, RegExp][] = [
  ["select", /<select\b/],
  ["details", /<details\b/],
  ["checkbox", /type="checkbox"/],
  ["radio", /type="radio"/],
  ["datalist", /<datalist\b/],
  ["date", /type="date"/],
];
/** A file input is ours when it is hidden under the app's own button. */
const visibleFile = (text: string) =>
  [...text.matchAll(/<input\b[^>]*?type="file"[^>]*?>/gs)].some((m) => !/\bhidden\b/.test(m[0]));

test("no native select, disclosure, checkbox, radio, datalist, date or visible file input outside the shared controls", () => {
  const files = Object.keys(sources);
  expect(files.length).toBeGreaterThan(100);
  const hits = files
    .filter((f) => !SHARED.has(f) && !(f in KEEP))
    .flatMap((f) => {
      const text = sources[f] ?? "";
      const found = NATIVE.filter(([, re]) => re.test(text)).map(([name]) => name);
      if (visibleFile(text)) found.push("file");
      return found.map((name) => `${f}: ${name}`);
    });
  expect(hits).toEqual([]);
});

test("every kept file still has the control it is kept for", () => {
  for (const f of Object.keys(KEEP))
    expect(sources[f], f).toMatch(/<select\b|<details\b|type="checkbox"|type="radio"/);
});

/** Match only the part drawn inside another control or edited in place. */
const EMBEDDED: Record<string, RegExp> = {
  "../ui/ChipField.tsx": /chipfield__input/, // the box holds the chips too
  "../features/documents/Filters.tsx": /type="search"/, // the frame includes the search icon
  "../features/find/FindWindow.tsx": /\.\.\.combobox/, // the search line includes the filters
  "../features/people/PassCard.tsx": /pcard__input/, // write straight on the card
  "../features/kinds/KindPage.tsx": /title--edit/, // the template title
  "../features/write/RecordEditor.tsx": /title--edit/, // the record title
  "../features/team-work/DeviationForm.tsx": /title--edit/, // the same
  "../features/write/RecordForm.tsx": /page\.(value|condition)"/, // the large value in the text
  "../features/write/QuickWrite.tsx": /quick__text/, // the capture box
  "../features/talk/TalkField.tsx": /\.\.\.suggest\.fieldProps/, // the question box
  "../features/talk/NoteCard.tsx": /tnote__t"/, // the record title on the card
  "../features/talk/Deed.tsx": /tnote__words/, // the text in the same card
};

test("each stand-alone text field uses fld, including the fields of React Aria", () => {
  const missing: string[] = [];
  for (const [file, text] of Object.entries(sources)) {
    for (const [tag] of text.matchAll(/<(?:input|textarea|Input|TextArea)\b(?:=>|[^>])*>/g)) {
      if (/\btype="(?:checkbox|radio|file|hidden|range|color|date)"/.test(tag)) continue;
      const classes = /\bclassName=\{?["'`](.*?)["'`]/.exec(tag)?.[1];
      if (classes?.split(/\s+/).includes("fld") || EMBEDDED[file]?.test(tag)) continue;
      missing.push(`${file}: ${tag.slice(0, 100)}`);
    }
  }
  expect(missing).toEqual([]);
});
