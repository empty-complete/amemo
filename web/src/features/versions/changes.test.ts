import { compareText, drawn, markedText, wordDiff } from "./changes";

/** The marked text as one reads it in a test: [-removed-], {+added+}. */
const shown = (a: string, b: string, own?: boolean) =>
  markedText(a, b, own)
    .replaceAll("\u2e24", "[-")
    .replaceAll("\u2e25", "-]")
    .replaceAll("\u2e22", "{+")
    .replaceAll("\u2e23", "+}");

test.each([
  [
    "one word",
    "Отвес не больше двух градусов",
    "Отвес не больше трёх градусов",
    "Отвес не больше [-двух-] {+трёх+} градусов",
  ],
  [
    "a word before a comma",
    "болты, гайки и шайбы",
    "шпильки, гайки и шайбы",
    "[-болты-] {+шпильки+}, гайки и шайбы",
  ],
  [
    "a removed word keeps its space",
    "Проверить старые болты",
    "Проверить болты",
    "Проверить [-старые-] болты",
  ],
  ["time stays whole", "Встреча в 18:12", "Встреча в 18:11", "Встреча в [-18:12-] {+18:11+}"],
  ["a lone digit", "Опора 5", "Опора 6", "[-Опора 5-] {+Опора 6+}"],
  ["a number with a comma is one", "не более 0,5 м/с", "не более 0,6 м/с", "не более [-0,5-] {+0,6+} м/с"],
  [
    "a space between two changes joins them",
    "крепить новым болтом",
    "крепить старой шпилькой",
    "крепить [-новым болтом-] {+старой шпилькой+}",
  ],
  [
    "a comma goes with the word it stands after",
    "Хомуты верхний и средний.",
    "Хомуты верхний, средний и нижний.",
    "Хомуты [-верхний и средний-] {+верхний, средний и нижний+}.",
  ],
  [
    "an added word brings its comma",
    "Растяжки и основание",
    "Растяжки, хомуты и основание",
    "Растяжки{+, хомуты+} и основание",
  ],
  ["a sign takes the word beside it", "Готово", "Готово.", "[-Готово-] {+Готово.+}"],
  ["a link is one thing", "см. [[Опора 1]]", "см. [[Опора 2]]", "см. [-[[Опора 1]]-] {+[[Опора 2]]+}"],
  ["a heading keeps its sign", "## Старый трос", "## Новый трос", "## [-Старый-] {+Новый+} трос"],
  [
    "a callout keeps its name",
    "> [!note] Трос\n> сухой",
    "> [!note] Трос\n> мокрый",
    "> [!note] Трос\n> [-сухой-] {+мокрый+}",
  ],
])("%s", (_, a, b, text) => {
  expect(shown(a, b)).toBe(text);
});

test("a text beside the other one marks only its own words", () => {
  const [a, b] = ["Отвес не больше двух градусов\n\nСухой", "Отвес не больше трёх градусов"];
  expect(shown(a, b, true)).toBe("Отвес не больше {+трёх+} градусов");
  expect(shown(b, a, true)).toBe("Отвес не больше {+двух+} градусов\n\n{+Сухой+}");
});

test("paragraphs: added, removed, moved; equal and empty texts", () => {
  expect(shown("Один", "Один\n\nДва")).toBe("Один\n\n{+Два+}");
  expect(shown("Один\n\nДва", "Один")).toBe("Один\n\n[-Два-]");
  const [rope, mast] = ["Один абзац про трос", "Другой про опору"];
  expect(shown(`${rope}\n\n${mast}`, `${mast}\n\n${rope}`)).toBe(`[-${rope}-]\n\n${mast}\n\n{+${rope}+}`);
  const same = "# Трос\n\nСухой.\n\n- раз\n- два\n\n```\nx = 1\n```";
  expect(markedText(same, same)).toBe(same);
  expect(shown("", "Текст")).toBe("{+Текст+}");
  expect(shown("Текст", "")).toBe("[-Текст-]");
  expect(markedText("", "")).toBe("");
});

test("a list goes by items, a table by rows and cells, code by lines", () => {
  expect(shown("- трос\n- блок\n- крюк", "- трос\n- блок стальной\n- ролик")).toBe(
    "- трос\n- блок {+стальной+}\n- [-крюк-]\n- {+ролик+}",
  );
  expect(shown("- [ ] смазать", "- [x] смазать")).toBe("- [ ] [-смазать-]\n- [x] {+смазать+}");
  const table = (rows: string) => `| Узел | Срок |\n|---|---|\n${rows}`;
  expect(shown(table("| Трос | 5 лет |\n| Блок | 3 года |"), table("| Трос | 6 лет |"))).toBe(
    table("| Трос | [-5-] {+6+} лет |\n| [-Блок-] | [-3 года-] |"),
  );
  const code = (line: string) => `\`\`\`js\na = 1\n${line}\n\`\`\``;
  expect(shown(code("# b"), code("# c"))).toBe(code("[-# b-]\n{+# c+}"));
});

test("both texts can be put together from the pieces, whatever is joined for the eye", () => {
  const texts = [
    "Хомуты верхний и средний.\n\nПроверить, затянуть, смазать",
    "Хомуты верхний, средний и нижний.\n\nЗатянуть; смазать\n\nЕщё раз",
    "",
    "a  b\n \nc_d 1,5 м²",
  ];
  for (const compare of [compareText, wordDiff])
    for (const a of texts)
      for (const b of texts) {
        const side = (op: string) =>
          compare(a, b)
            .filter((p) => p.op !== op)
            .map((p) => p.text)
            .join("");
        expect([side("add"), side("del")]).toEqual([a, b]);
      }
});

test("a space is never marked, one stands between the old and the new", () => {
  expect(drawn(compareText("раз два", "раз три четыре"))).toEqual([
    { text: "раз ", op: "same" },
    { text: "два", op: "del" },
    { text: " ", op: "same" },
    { text: "три четыре", op: "add" },
  ]);
});

it("keeps complete text for long, unrelated passages without a quadratic matrix", () => {
  const a = "🙂 old ".repeat(12000);
  const b = "✨ new ".repeat(13000);
  const side = (op: string) =>
    wordDiff(a, b)
      .filter((p) => p.op !== op)
      .map((p) => p.text)
      .join("");
  expect([side("add"), side("del")]).toEqual([a, b]);
});
