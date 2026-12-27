// Текст записи выглядит одинаково везде, где стоит: его стили приходят вместе со страницей, названия частей и слова
// окна его не меняют, а длинная строка кода не раздвигает страницу.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = (f: string) => readFileSync(resolve(process.cwd(), "src/features", f), "utf8");

test("страница с текстом записи сама берёт его стили", () => {
  for (const f of [
    "record/RecordPage.tsx",
    "review/ReviewPage.tsx",
    "source/ObjectPage.tsx",
    "write/NewRecord.tsx",
    "crystals/far/FarRecord.tsx",
  ])
    expect(src(f), f).toMatch(/^import "[./]+(?:record\/)?record\.css";$/m);
});
