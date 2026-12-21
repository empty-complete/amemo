import samples from "./hashtagSamples.json";
import { bodyTags, hashtagsOf } from "./tokens";

// the same list amemo/drafts.py hashtags() is tested on (tests/test_tag_pool.py): one text, the same tags
test.each(samples.samples)("hashtagsOf reads the tags the service reads: %j", ({ text, tags }) => {
  expect(hashtagsOf(text)).toEqual(tags);
});

// the full editor reads a Markdown body as the Obsidian import does (amemo/migrate/obsidian.py, inline_tags)
test.each([
  ["```c\n#include <x>\n#define N 1\n```\nтекст #работа", ["работа"]],
  ["~~~css\n#app { color: #fff }\n~~~", []],
  ["Акцент — #7c5cff и #fff, а #cafe1 и #bead — теги", ["cafe1", "bead"]],
  ["`#code` и ``#двойной`` и #тег", ["тег"]],
  ["```inline``` код в начале строки\n#после", ["после"]],
  ["```\n#блок\n````\n#после", ["после"]],
  ["[[Заметка#Раздел]] [x](https://a.io/#frag) https://b.io/#c #ок", ["ок"]],
  ["вложенный #project/alpha и #Тег и #тег", ["project/alpha", "Тег"]],
  ["# Заголовок\n#5 и #2024-01", []],
])("bodyTags(%j)", (text, tags) => {
  expect(bodyTags(text)).toEqual(tags);
});
