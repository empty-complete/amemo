import { HttpResponse, http } from "msw";
import { expect, it, vi } from "vitest";
import { server } from "../../mocks/node";
import { renderMarkdown } from "../record/markdown";
import {
  bindNewThread,
  draft,
  draftKey,
  type Entry,
  freezeContext,
  launchWords,
  ownerKey,
  pendingWords,
  renderedRange,
  renewed,
  type Source,
  selectionRange,
  showContext,
  takeWords,
  writeDraft,
} from "./context";
import { mentionAt } from "./mentions";

it("keeps the first version and the Unicode offsets of the second equal phrase", () => {
  const text = "😀 same same";
  const range = selectionRange(text, text.lastIndexOf("same"), text.length);
  expect(range).toEqual({ start: 7, end: 11, quote: "same" });
  const source: Source = { atom: "a", crystal: "c", number: 3, field: "body", language: "en", ...range! };
  const owner = ownerKey("vault", "owner"),
    key = draftKey(owner, "t");
  showContext(owner, [{ kind: "source", source }]);
  writeDraft(owner, key, "C");
  source.number = 4;
  showContext(owner, []);
  expect(draft(key).entries).toEqual([{ kind: "source", source: { ...source, number: 3 } }]);
  expect(draft(draftKey(ownerKey("other", "owner"), "t")).entries).toBeNull();
  expect(freezeContext([source])[0]).not.toBe(source);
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
  writeDraft(owner, guest, "My next question");
  bindNewThread(owner, "assigned");
  expect(draft(guest).text).toBe("");
  expect(draft(draftKey(owner, "assigned")).text).toBe("My next question");
});

it("reads whole records again before they are sent and leaves a chosen part as it was", async () => {
  const [whole, other, crystal] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const place = { crystal, number: 1, language: "en", start: 0, end: 3, quote: "Old" } as const;
  const chosen: Entry = { kind: "source", source: { ...place, atom: other, field: "body" } };
  const entries: Entry[] = [
    { kind: "source", wholeAtom: true, title: "Dew", source: { ...place, atom: whole, field: "body" } },
    chosen,
    { kind: "graph", edges: [] },
  ];
  const now = { ...place, atom: whole, number: 2, quote: "New" };
  const edges = [{ src: `atm:${whole}`, dst: `atm:${other}`, rel: "supports" }];
  const read = http.post("*/api/v1/catalyst/dialogue/context", async ({ request }) => {
    expect(await request.json()).toEqual({ atoms: [whole, other], language: "en" });
    const sources = [
      { ...now, field: "body" },
      { ...now, field: "description" },
      { ...now, atom: other, field: "body" },
    ];
    return HttpResponse.json({ sources, edges, nodes: [] });
  });
  server.use(read);
  expect(await renewed(entries, "en")).toEqual([
    { kind: "source", wholeAtom: true, title: "Dew", source: { ...now, field: "body" } },
    { kind: "source", wholeAtom: true, title: "Dew", source: { ...now, field: "description" } },
    chosen,
    { kind: "graph", edges },
  ]);
  // the service cannot read them now: everything stays, and it says so when they are sent
  server.use(http.post("*/api/v1/catalyst/dialogue/context", () => HttpResponse.error()));
  expect(await renewed(entries, "en")).toEqual(entries);
});

it("puts the words of the search after what already stands in the field, and once", () => {
  const owner = ownerKey("vault", "searcher");
  const key = draftKey(owner, null);
  launchWords(owner, "ветер");
  expect(pendingWords(owner)).toBe("ветер");
  takeWords(owner, key);
  expect(pendingWords(owner)).toBeUndefined();
  expect(draft(key).text).toBe("ветер");
  launchWords(owner, "ветер");
  takeWords(owner, key);
  expect(draft(key).text).toBe("ветер");
  writeDraft(owner, key, "Почему?");
  launchWords(owner, "ветер");
  takeWords(owner, key);
  expect(draft(key).text).toBe("Почему?\nветер");
});

it("a new load of the page keeps the words of the field, once", async () => {
  const owner = ownerKey("vault", "reload");
  writeDraft(owner, draftKey(owner, null), "Half a question");
  window.dispatchEvent(new Event("pagehide"));
  vi.resetModules();
  const next = await import("./context");
  expect(next.draft(draftKey(owner, null)).text).toBe("Half a question");
  expect(sessionStorage.getItem("amemo.chat.drafts")).toBeNull();
});
