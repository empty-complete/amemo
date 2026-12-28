import { kindChoice, kindCode } from "./kindChoice";

test("a reviewed alias is offered under the kind it names; the kind code is what is chosen", () => {
  const vocab = [
    {
      code: "note",
      label: { ru: "заметка", en: "note" },
      aliases: [{ code: "thought", label: { ru: "Мысль" } }],
    },
    { code: "fact", label: { ru: "факт", en: "fact" }, aliases: [] },
  ];
  expect(kindChoice(vocab, "note", "ru")).toBe("Заметка — Мысль");
  expect(kindChoice(vocab, "fact", "ru")).toBe("Факт");
  expect(kindCode(vocab, "thought")).toBe("note");
});
