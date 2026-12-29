import {
  agentName,
  creditName,
  dayText,
  effortTitle,
  formatSize,
  formatValue,
  modelTitle,
  plainPreview,
  programOf,
  unitLabel,
  valueBesideTitle,
  writerLine,
} from "./format";

test("значения словами", () => {
  expect(formatValue({ value_text: "±2", unit: "%" })).toBe("±2 %");
  expect(formatValue({ amount: 60, unit: "s" })).toBe("60 с");
  expect(formatValue({ lower_bound: -40, upper_bound: 60, unit: "Cel" })).toBe("−40…60 °C");
  expect(formatValue({ value_text: "IP65" })).toBe("IP65");
  expect(formatValue({ upper_bound: 90, unit: "%" })).toBe("до 90 %");
  expect(unitLabel("hPa", "en")).toBe("hPa");
});

test("only a whole trailing quantity with the same sign and unit replaces the value", () => {
  expect(valueBesideTitle("Допуск: +/- 2\u202f%", "±2 %")).toBe("");
  expect(valueBesideTitle("Height −1 800mm", "-1800 mm")).toBe("");
  expect(valueBesideTitle("Range: 0 ... 100 %", "0…100 %")).toBe("");
  for (const title of ["12 %", "1 002 %", "0…2 %", "− 2 %", "±2 %", "до 2 %", "2 % max", "2 V"]) {
    expect(valueBesideTitle(title, "2 %")).toBe("2 %");
  }
  expect(valueBesideTitle("Power: 2 MW", "2 mW")).toBe("2 mW");
});

test("a spaced dash separates the title from a positive value", () => {
  expect(valueBesideTitle("Порог – 20 °C", "20 °C")).toBe("");
  expect(valueBesideTitle("Порог – 20 °C", "−20 °C")).toBe("−20 °C");
  expect(valueBesideTitle("Порог − 20 °C", "20 °C")).toBe("20 °C");
});

test("составные единицы UCUM словами", () => {
  expect(formatValue({ amount: 26, unit: "A.h" })).toBe("26 А·ч");
  expect(unitLabel("A.h", "en")).toBe("A·h");
  expect(formatValue({ amount: 90, unit: "d" })).toBe("90 сут");
  expect(unitLabel("cm2", "en")).toBe("cm²");
  expect(unitLabel("m2")).toBe("м²");
  expect(unitLabel("m2.K/W")).toBe("м²·К/Вт");
  expect(unitLabel("W/(m2.K)")).toBe("Вт/(м²·К)");
  expect(unitLabel("W/(m2.K)", "en")).toBe("W/(m²·K)");
  expect(unitLabel("zz.q")).toBe("zz.q"); // незнакомое — как есть
});

test("размер и агент", () => {
  expect(formatSize(40666)).toMatch(/^39,7\sКБ$/);
  expect(agentName("model:extractor")).toBe("Extractor");
  expect(agentName("model:keeper")).toBe("Каталист");
  expect(agentName("model:keeper", "en")).toBe("Catalyst");
  // on a server a program carries its member; the address of a site has a dot of its own
  expect(programOf("model:claude-code.anna")).toBe("model:claude-code");
  expect(programOf("model:cloud-claude.ai-00dd")).toBe("model:cloud-claude.ai-00dd");
  expect(programOf("model:cloud-claude.ai-00dd.anna-k.2")).toBe("model:cloud-claude.ai-00dd");
  expect(agentName("model:cloud-claude.ai-00dd.anna-k.2")).toBe("Claude Cloud");
  expect(agentName("model:cloud-chatgpt.com-1234", "en")).toBe("ChatGPT Cloud");
  expect(agentName("model:cloud-my-site.example-2afe")).toBe("my-site.example");
  expect(agentName("model:keeper", "ru", { uid: "u", name: "Анна" })).toBe("Каталист");
  expect(agentName("person:anna")).toBe("anna");
});

test("агент и человек ревизии", () => {
  const anna = { uid: "0190b5a0-0000-7000-8000-000000000001", name: "Анна" };
  expect(agentName("person:anna", "ru", anna)).toBe("Анна");
  expect(agentName("model:claude-code", "ru", anna)).toBe("Анна, Claude Code");
  expect(agentName("model:claude-code", "ru", anna, "claude-opus-5-6", "xhigh")).toBe(
    "Анна, Opus\u00a05.6 XHigh",
  );
  expect(agentName("model:codex", "en", anna, "gpt-5.2-codex")).toBe("Анна, GPT-5.2 Codex");
  expect(agentName("model:claude", "ru", null)).toBe("Claude");
  expect(agentName("person:anna", "ru", { uid: anna.uid, name: null })).toBe("anna");
});

test("a program of a server is named without the member at its end", () => {
  expect(agentName("model:claude-code.anna")).toBe("Claude Code");
  expect(agentName("model:gpt-5.2-codex.anna-k.2")).toBe("GPT 5.2 Codex");
  expect(agentName("model:gpt-5.2")).toBe("GPT 5.2");
  expect(agentName("model:keeper.anna")).toBe("Каталист");
  expect(agentName("person:anna.k")).toBe("anna.k");
  expect(creditName({ writer: "model:keeper.anna" } as never, ((key: string) => key) as never)).toBe(
    "search.writerRole.catalyst",
  );
});

test("кто записал — одной строкой: программа своим именем, в скобках тот, для кого", () => {
  const [me, misha] = ["0190b5a0-0000-7000-8000-000000000001", "0190b5a0-0000-7000-8000-000000000002"];
  const orlov = { uid: misha, name: "Михаил Орлов" };
  expect(writerLine("person:misha", orlov, me)).toEqual({ text: "Михаил Орлов" });
  expect(writerLine("model:claude-code", orlov, me)).toEqual({
    text: "Claude Code (Михаил)",
    hint: "Claude Code (Михаил Орлов)",
  });
  expect(writerLine("model:claude-code", { uid: me, name: "Анна Белова" }, me).text).toBe("Claude Code");
  expect(writerLine("model:codex", null, me).text).toBe("Codex");
  expect(writerLine("model:keeper", orlov, me).text).toBe("Каталист");
  // amemo itself is not somebody's agent
  expect(writerLine("model:amemo-migrations", orlov, me).text).toBe("amemo");
  expect(agentName("model:amemo-link-review", "ru", orlov)).toBe("amemo");
});

test("model ids and efforts as people say them", () => {
  expect(modelTitle("claude-opus-5-6")).toBe("Opus\u00a05.6");
  expect(modelTitle("claude-sonnet-5")).toBe("Sonnet\u00a05");
  expect(modelTitle("claude-sonnet-5-6")).toBe("Sonnet\u00a05.6");
  expect(modelTitle("gpt-5.2-codex")).toBe("GPT-5.2 Codex");
  expect(modelTitle("mistral-large")).toBe("mistral-large");
  expect(effortTitle("xhigh")).toBe("XHigh");
  expect(effortTitle("medium")).toBe("Medium");
});

test("a preview line has no Markdown marks and no formula source, codes keep their underscore", () => {
  expect(plainPreview("… до 90 %. ## Суть источника …")).toBe("… до 90 %. Суть источника …");
  expect(plainPreview("Время T_d = \\frac{b\\,\\gamma}{a - \\gamma}, \\quad при этом")).toBe(
    "Время при этом",
  );
  expect(plainPreview("**Жирный** и _курсив_, SNIP_2.01")).toBe("Жирный и курсив, SNIP_2.01");
  expect(plainPreview("формула $x^2$ и $$\\int f$$ конец")).toBe("формула и конец");
});

test("money and file paths in a preview are words, not formulas", () => {
  expect(plainPreview("Цена от $5 до $7 за метр")).toBe("Цена от $5 до $7 за метр");
  expect(plainPreview("Лежит в C:\\Works\\load.pdf и \\\\nas\\docs")).toBe(
    "Лежит в C:\\Works\\load.pdf и \\\\nas\\docs",
  );
});

test("a path, a login and a mark of a formula inside a path stay words (read-13 words-2)", () => {
  expect(plainPreview("Файл `C:\\Works\\a.pdf` и src\\web\\app, вход DOMAIN\\user")).toBe(
    "Файл C:\\Works\\a.pdf и src\\web\\app, вход DOMAIN\\user",
  );
  expect(plainPreview("C:\\(old)\\отчёт лежит в архиве")).toBe("C:\\(old)\\отчёт лежит в архиве");
  expect(plainPreview("Было 5$ за штуку, стало 6$ за две")).toBe("Было 5$ за штуку, стало 6$ за две");
});

test("formulas go, closed or cut off, with an index in Russian too", () => {
  expect(plainPreview("Напор при \\(\\Delta t_{max")).toBe("Напор при");
  expect(plainPreview("При \\(T_{вн}\\) и \\[a+b\\] дальше")).toBe("При и дальше");
  expect(plainPreview("Здесь $T_{вн}$ и $n$ раз")).toBe("Здесь и раз");
});

test("signs that only look like Markdown stay, its marks go", () => {
  expect(plainPreview("На C# и F#, T > 5 °C, P(A|B), 2 * 3 * 4, см. [1]")).toBe(
    "На C# и F#, T > 5 °C, P(A|B), 2 * 3 * 4, см. [1]",
  );
  expect(plainPreview("Метка #научка и [[atm:1|Насос]], [[Клапан]], [сайт](https://a.b/c)")).toBe(
    "Метка #научка и Насос, Клапан, сайт",
  );
  expect(plainPreview("# Глава\n* пункт *важный*\n> цитата")).toBe("Глава. пункт важный цитата");
  expect(plainPreview("до 90 %. ## Суть источника\nПогрешность нормируется")).toBe(
    "до 90 %. Суть источника. Погрешность нормируется",
  );
  expect(plainPreview("| Марка | Цена |\n|---|---|\n| А1 | 5 |")).toBe("Марка Цена А1 5");
});

test("a preview line reads callouts, tasks, marked words and links as the page does", () => {
  expect(plainPreview("> [!warning] Не готово\n> Ответа нет 3 дня.")).toBe("Не готово. Ответа нет 3 дня.");
  expect(plainPreview("> [!tip]-\n> Смазать")).toBe("Совет. Смазать");
  // a part of a longer text in one line, as the search gives it
  expect(plainPreview("… до 5 мм. > [!note] Зазор …")).toBe("… до 5 мм. Зазор …");
  expect(plainPreview("- [x] Снять трос")).toBe("- Снять трос");
  expect(plainPreview("==важно== и x==1 и y==2")).toBe("важно и x==1 и y==2");
  expect(plainPreview("[[Мачта\\|верх]], [[Мачта#Расчёт 2]]")).toBe("верх, Мачта#Расчёт 2");
});

test("день другого года назван с годом, и все дни на экране идут отсюда", () => {
  const now = new Date();
  const old = new Date(now.getFullYear() - 1, 4, 12);
  expect(dayText(new Date(now.getFullYear(), 4, 12), "ru")).toBe("12 мая");
  expect(dayText(old, "ru", { month: "short" })).toContain(String(old.getFullYear()));
  expect(dayText("no date", "ru")).toBe("Invalid Date");
  const sources = import.meta.glob(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}", "!./format.ts"], {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;
  expect(Object.keys(sources).length).toBeGreaterThan(200);
  // a day and a month written out without a year elsewhere: last year would look like this one
  const noYear = /day: "numeric"(?![^;]*year:)/;
  const bare = Object.keys(sources).filter((file) => noYear.test(sources[file] ?? ""));
  expect(bare).toEqual([]);
});
