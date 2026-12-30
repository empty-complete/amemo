import { correctedSources, correctedWords } from "./changedQuote";

const q = {
  position: 1,
  object: "file",
  quote: "Span 1/200.",
  anchor: "Span 1/250.",
  version: 3,
  digest: "new",
  page: 5,
};

test("only the chosen citation moves, with its heading and without obsolete context", () => {
  const heading = { type: "heading", value: "Span" };
  const page = { type: "page", value: "3" };
  const first = { object: "obj:file", quote: q.quote, selectors: [page, heading] };
  const second = { ...first, prefix: "old", suffix: "context" };
  const next = correctedSources([first, second], [q]);
  expect(next[0]).toBe(first);
  expect(next[1]).toEqual({
    object: "obj:file",
    quote: q.anchor,
    selectors: [{ ...page, value: "5" }, heading],
    object_version: 3,
    digest: "new",
  });
  const third = correctedSources([first, { ...second, selectors: [heading] }], [q]);
  expect(third[1]?.selectors).toEqual([heading]);
});

test.each([
  ["1/200", "1/250"],
  ["Up to 1/200.", "Up to 1/250."],
  ["1/200 and 1/200", null],
  ["1/2000", null],
  ["No number", null],
])("decide whether the old value in %s can be replaced", (label, expected) => {
  expect(correctedWords({ label }, [q])?.label ?? null).toBe(expected);
});

test.each([200, 0.005])("a fraction cannot safely replace the amount %s", (amount) => {
  expect(correctedWords({ label: q.quote, content: { values: [{ amount }] } }, [q])).toBeNull();
});

test("the value changes everywhere in one step and never crosses units", () => {
  const diff = { ...q, quote: "Span 5 mm", anchor: "Span 7 mm" };
  const payload = {
    label: { en: "Span 5 mm" },
    summary_plain: { en: "5" },
    body: { en: "Up to 5 mm" },
    content: { values: [{ property: "length", amount: 5, unit: "mm" }] },
  };
  expect(correctedWords(payload, [diff])).toEqual({
    label: { en: "Span 7 mm" },
    summary_plain: { en: "7" },
    body: { en: "Up to 7 mm" },
    content: { values: [{ property: "length", amount: 7, unit: "mm" }] },
  });
  expect(correctedWords({ ...payload, body: "5 m" }, [diff])).toBeNull();
  expect(correctedWords(payload, [{ ...diff, anchor: "Span 7 m" }])).toBeNull();
  expect(correctedWords(payload, [{ ...diff, anchor: "Span 5 m" }])).toBeNull();
  expect(correctedWords({ label: "A5" }, [diff])).toBeNull();
  expect(correctedWords({ content: { values: [{ amount: 5, unit: "m" }] } }, [diff])).toBeNull();
});

test.each([
  ["0,5 кПа", "0,6 кПа", 0.5, 0.6],
  ["0,85 кПа", "0,90 кПа", 0.85, 0.9],
  ["1 200 кг", "1 300 кг", 1200, 1300],
  ["10 200 кг", "10\u202f500 кг", 10200, 10500],
  ["−5 мм", "‒7 мм", -5, -7],
] as const)("correct %s in the words and as a JSON number", (quote, anchor, amount, next) => {
  const values = [{ property: "value", amount }];
  const payload = { label: quote, body: String(amount), content: { values } };
  expect(correctedWords(payload, [{ ...q, quote, anchor }])).toEqual({
    label: anchor,
    body: anchor.slice(0, anchor.lastIndexOf(" ")),
    content: { values: [{ property: "value", amount: next }] },
  });
});

test("check the table and both kinds of qualifier, including amounts written another way", () => {
  const diff = { ...q, quote: "0,85", anchor: "0,90" };
  const payload = {
    label: "0.850",
    content: {
      table: { rows: [["A", 0.85]] },
      values: [{ amount: 5, qualifiers: [{ upper_bound: 0.85 }] }],
    },
    qualifiers: [{ lower_bound: 0.85 }],
  };
  expect(correctedWords(payload, [diff])).toEqual({
    label: "0,90",
    content: {
      table: { rows: [["A", 0.9]] },
      values: [{ amount: 5, qualifiers: [{ upper_bound: 0.9 }] }],
    },
    qualifiers: [{ lower_bound: 0.9 }],
  });
  const content = { values: [{ amount: 99 }] };
  expect(correctedWords({ ...payload, content }, [diff])).toBeNull();
  const next = { ...q, quote: "0,9", anchor: "1,0" };
  expect(correctedWords({ ...payload, body: "0.9" }, [diff, next])).toBeNull();
});
