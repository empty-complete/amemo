import { expect, it, vi } from "vitest";
import { renderMarkdown } from "../record/markdown";
import {
  bindNewThread,
  draft,
  draftKey,
  type Entry,
  launchContext,
  launchWords,
  ownerKey,
  pendingLaunch,
  recordsOf,
  renderedRange,
  returnSelected,
  selectedOf,
  selectionRange,
  showContext,
  spendSelected,
  takeLaunch,
  tellUnsent,
  updateDraft,
} from "./context";
import { mentionAt } from "./mentions";

it("counts the place of a phrase in letters, not in halves of an emoji", () => {
  const text = "😀 same same";
  const range = selectionRange(text, text.lastIndexOf("same"), text.length);
  expect(range).toEqual({ start: 7, end: 11, quote: "same" });
});

it("resolves repeated plain text by DOM position and rejects ambiguous markdown", () => {
  const root = document.createElement("div");
  root.textContent = "😀 same same";
  document.body.append(root);
  const r = document.createRange();
  r.setStart(root.firstChild!, 8);
  r.setEnd(root.firstChild!, 12);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  expect(renderedRange(root, "😀 same same", sel)).toEqual({ quote: "same", start: 7, end: 11 });
  expect(renderedRange(root, "😀 **same** same", sel)).toBeNull();
  sel.removeAllRanges();
  root.remove();
});

/** What the person drew over on the page: from the first letter of `from` to the last letter of `to`. */
async function drawnOver(text: string, from: string, to = from) {
  const root = document.createElement("div");
  root.append(await renderMarkdown(text));
  document.body.append(root);
  const place = (words: string, end: boolean) => {
    const all = root.textContent ?? "";
    let at = all.indexOf(words) + (end ? words.length : 0);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (end ? at <= node.length : at < node.length) return { node, at };
      at -= node.length;
    }
    throw new Error(`not drawn: ${words}`);
  };
  const [start, stop] = [place(from, false), place(to, true)];
  const range = document.createRange();
  range.setStart(start.node, start.at);
  range.setEnd(stop.node, stop.at);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const found = renderedRange(root, text, selection);
  selection.removeAllRanges();
  root.remove();
  return found?.quote ?? null;
}

it("finds the place of drawn words in the stored text", async () => {
  // a number with its unit stands in a mark of its own
  expect(await drawnOver("Пролёт **длиной** 42 м, высота 7 м", "42 м")).toBe("42 м");
  expect(await drawnOver("Пролёт **длиной** 42 м", "Пролёт", "42 м")).toBe("Пролёт **длиной** 42 м");
  // the address of a link holds the same number
  expect(await drawnOver("Опора [[atm:0193-42|С-1]] на 42 м", "42")).toBe("42");
  expect(await drawnOver("Опора [[atm:0193|С-1]] **поднята**", "Опора", "С-1")).toBe("Опора [[atm:0193|С-1");
  expect(await drawnOver("- [x] снять\n- [ ] смазать", "снять", "смазать")).toBe("снять\n- [ ] смазать");
  const table = "| Что | Стало |\n|---|---|\n| [[atm:0193|С-1]] | 3,726 м |";
  expect(await drawnOver(table, "С-1", "3,726 м")).toBe("С-1]] | 3,726 м");
  // the word of a head without a title is drawn, not written
  const callout = "> [!tip]-\n> Смазать **7** роликов";
  expect(await drawnOver(callout, "Совет", "роликов")).toBe("Смазать **7** роликов");
  expect(await drawnOver("> [!tip]\n> Совет один", "Совет")).toBeNull();
  expect(await drawnOver("**5** м и `5` м", "5")).toBeNull();
});

it("gives a place only to the very words that were selected", async () => {
  // two cells are two words, one cell is one
  const table = "| Что | До | После |\n|---|---|---|\n| 1 | 5 | 15 |";
  expect(await drawnOver(table, "15")).toBe("15");
  expect(await drawnOver(table, "1", "5")).toBe("1 | 5");
  expect(await drawnOver("**Болты** 1*5 и 15", "15")).toBe("15");
  // what is not shown may stand between two letters, and the marks of a heading between two lines
  const link = "[карта](https://example.org/a), лист 2";
  expect(await drawnOver(link, "карта", "лист 2")).toBe(link.slice(1));
  expect(await drawnOver("Трос\n\n## Мостик 2", "Трос", "Мостик 2")).toBe("Трос\n\n## Мостик 2");
  // code and the address of a picture without words are shown: the same words stand there too
  expect(await drawnOver("`rows[i](name)` берёт name", "name")).toBeNull();
  expect(await drawnOver("![](https://example.org/b.png) и b.png", "b.png")).toBeNull();
  // a formula stands on the page twice, once for the eye
  expect(await drawnOver("Пролёт $L$ велик", "L")).toBe("L");
});

it("treats email and closed formulas as text", () => {
  expect(mentionAt("ann@example.com")).toBeNull();
  expect(mentionAt("$x$ = 2")).toBeNull();
  expect(mentionAt("Compare [[Time")).toMatchObject({ kind: "atom", q: "Time" });
});

it("moves an unsent follow-up into the assigned thread and leaves a new draft empty", () => {
  const owner = ownerKey("typing", "owner");
  const guest = draftKey(owner, null);
  updateDraft(guest, { text: "My next question" });
  bindNewThread(owner, "assigned");
  expect(draft(guest).text).toBe("");
  expect(draft(draftKey(owner, "assigned")).text).toBe("My next question");
});

const page = (atom: string, title: string, passive = false): Entry => ({
  kind: "source",
  wholeAtom: true,
  passive,
  title,
  source: { atom, crystal: "c", number: 1, field: "body", language: "en", start: 0, end: 3, quote: "Dew" },
});

it("asks about the records named in the words first, then about what lies open", () => {
  const owner = ownerKey("vault", "reader");
  const hide = showContext(owner, [page("a", "Dew", true), page("a", "Dew", true), page("b", "Frost", true)]);
  const named = [
    { ref: "atm:c", label: "Rime" },
    { ref: "atm:d", label: "Hail" },
  ];
  // «Hail» was named and then rubbed out of the words
  expect(recordsOf(owner, { text: "How is [[Rime]] made?", named }, 12)).toEqual(["atm:c", "atm:a", "atm:b"]);
  expect(recordsOf(owner, { text: "How is [[Rime]] made?", named }, 2)).toEqual(["atm:c", "atm:a"]);
  hide();
  expect(recordsOf(owner, { text: "Why?", named: [] }, 12)).toEqual([]);
});

it("names the open record whatever is selected in it, and the selected words with it", () => {
  const owner = ownerKey("vault", "marker");
  const open = (entry: Entry) => {
    const hide = showContext(owner, [entry]);
    const about = [recordsOf(owner, { text: "What is this?", named: [] }, 12), selectedOf(owner, 5)];
    hide();
    return about;
  };
  expect(open(page("a", "Dew", true))).toEqual([["atm:a"], undefined]);
  expect(open(page("a", "Dew"))).toEqual([["atm:a"], "Dew"]);
  // words with no one place in the saved text; a text being typed is the page itself, nothing is selected in it
  expect(open({ kind: "draft", atom: "a", quote: "Rime" })).toEqual([["atm:a"], "Rime"]);
  expect(open({ kind: "draft", atom: "a", quote: "Rime", passive: true })).toEqual([["atm:a"], undefined]);
  expect(open({ kind: "draft", atom: "a", quote: "Rime, dew" })).toEqual([["atm:a"], undefined]);
});

it("gives the selected words to one question, and to the next one only when they are selected anew", () => {
  const owner = ownerKey("vault", "asker");
  const about = () => [recordsOf(owner, { text: "Why?", named: [] }, 12), selectedOf(owner, 5)];
  const hide = showContext(owner, [page("a", "Dew")]);
  expect(about()).toEqual([["atm:a"], "Dew"]);
  spendSelected(owner);
  expect(about()).toEqual([["atm:a"], undefined]);
  returnSelected(owner);
  expect(about()).toEqual([["atm:a"], "Dew"]);
  spendSelected(owner);
  hide();
  const close = showContext(owner, [page("a", "Dew")]);
  expect(about()).toEqual([["atm:a"], "Dew"]);
  close();
});

it("puts the words of the search after what already stands in the field, and once", () => {
  const owner = ownerKey("vault", "searcher");
  const key = draftKey(owner, null);
  launchWords(owner, "ветер");
  expect(pendingLaunch(owner)?.words).toBe("ветер");
  takeLaunch(owner, key);
  expect(pendingLaunch(owner)).toBeUndefined();
  expect(draft(key).text).toBe("ветер");
  launchWords(owner, "ветер");
  takeLaunch(owner, key);
  expect(draft(key).text).toBe("ветер");
  updateDraft(key, { text: "Почему?" });
  launchWords(owner, "ветер");
  takeLaunch(owner, key);
  expect(draft(key).text).toBe("Почему?\nветер");
});

it("names the records chosen on the map in the words and hands a document over as a file", () => {
  const owner = ownerKey("vault", "mapper");
  const key = draftKey(owner, null);
  launchContext(owner, [
    page("a", "Dew"),
    page("b", "The page that lies open", true),
    { kind: "document", object: "o", version: 2, name: "plan.pdf" },
  ]);
  expect(takeLaunch(owner, key)).toEqual([{ object: "o", version: 2, name: "plan.pdf" }]);
  expect(draft(key)).toEqual({ text: "[[Dew]]", named: [{ ref: "atm:a", label: "Dew" }] });
});

it("a new load of the page keeps the words of the field, once, after a question that did not leave", async () => {
  const key = draftKey(ownerKey("vault", "reload"), null);
  const named = [{ ref: "atm:a", label: "Dew" }];
  updateDraft(key, { text: "Is it [[Dew]]?", named });
  tellUnsent(() => [[key, { text: "What is wet?", named: [] }]]);
  window.dispatchEvent(new Event("pagehide"));
  vi.resetModules();
  const next = await import("./context");
  expect(next.draft(key)).toEqual({ text: "What is wet?\nIs it [[Dew]]?", named });
  expect(sessionStorage.getItem("amemo.chat.drafts")).toBeNull();
});
