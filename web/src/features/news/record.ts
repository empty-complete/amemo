import { formatValue } from "../../ui/format";
import { WIKI, wikiParts } from "../../ui/textMarks";
import { type FieldChange, paragraphs } from "../review/diff";
import { quoteIn } from "../source/mark";
import { normalize } from "../source/quote";
import { type Need, recordOf, values, versionOf } from "./kinds";

/** The existing words of the first changed paragraph. A pure addition is only in the proposal above the page. */
function before(changes: FieldChange[] | null) {
  const part = changes?.find((c) => ["body", "description", "summary_plain"].includes(c.field));
  if (!part) return;
  const changed = paragraphs(part.pieces).find((p) => !p.same);
  if (!changed) return;
  return changed.pieces
    .filter((p) => p.op !== "add")
    .map((p) => p.text)
    .join("");
}

function passage(row: Need, changes: FieldChange[] | null) {
  switch (row.kind) {
    case "answered":
      return values(row, "answered").text;
    case "deviation":
      return values(row, "deviation").text;
    case "refuted":
      return values(row, "refuted").claim;
    case "edit":
    case "import":
      return before(changes);
  }
}

/** Match across inline links and emphasis without changing the reader's selection or the rendered Markdown. */
function words(column: HTMLElement, text: string) {
  const plain = text
    .replace(/…$/, "")
    .replace(WIKI, (_, inside) => wikiParts(inside).words)
    .replace(/\*\*|__|`|==/g, "");
  for (const root of column.querySelectorAll<HTMLElement>(".rec__text, .rec__title")) {
    const hit = quoteIn(root, [text, plain]);
    if (!hit) continue;
    const { nodes, start, end } = hit;
    const first = nodes[start.span];
    const last = nodes[end.span];
    if (!first?.parentElement || !last) continue;
    const range = document.createRange();
    range.setStart(first, start.offset);
    range.setEnd(last, end.offset);
    const element = first.parentElement.closest<HTMLElement>("p, li, td, th, pre, h1, h2, h3, h4, h5, h6");
    return { element: element ?? first.parentElement, range };
  }
}

/** A record, the comparison and its Markdown can arrive in any order. Only light the requested text once. */
export function lightQuestion(above: HTMLElement, row: Need, lang: string, changes: FieldChange[] | null) {
  const page = above.parentElement;
  const version = versionOf(row);
  const edit = row.kind === "edit" || row.kind === "import" ? values(row, "edit") : null;
  const title = row.kind === "rule" || edit?.fields?.includes("label");
  const claim = row.kind === "refuted" ? values(row, "refuted") : null;
  const value = claim?.claim ? null : (claim?.value ?? edit?.value?.before);
  const number = normalize(formatValue(value, lang));
  const text = !title && !number && passage(row, changes);
  if (!page || !(version || title || number || text)) return;

  let clear = () => {};
  const look = () => {
    const record = above.nextElementSibling;
    if (!(record instanceof HTMLElement) || record.dataset.of !== recordOf(row)) return;
    const column = record.querySelector<HTMLElement>(".rec__col");
    if (!column || column.dataset.shownVersion !== version || !column.querySelector(".rec__title")) return;
    const hit = text ? words(column, text) : undefined;
    const targets: HTMLElement[] = [];
    if (version) {
      if (column.querySelector(".rec__text .prose:empty")) return;
      targets.push(...column.querySelectorAll<HTMLElement>("ins, del"));
    }
    if (number) {
      const fields = ".rec__value > span:first-child, .facts__row dd";
      for (const el of column.querySelectorAll<HTMLElement>(fields)) {
        const said = normalize(el.textContent ?? "");
        if (said === number || said.startsWith(`${number} `)) targets.push(el);
      }
    }
    if (title) targets.push(...column.querySelectorAll<HTMLElement>(".rec__title"));
    if (hit) targets.push(hit.element);
    if (!targets.length) return;
    seen.disconnect();
    clearTimeout(timer);
    // The versions page already brings its first change into view.
    if (!version) targets[0]?.scrollIntoView?.({ block: "nearest" });
    if (hit && typeof Highlight !== "undefined" && CSS.highlights) {
      const mark = new Highlight(hit.range);
      CSS.highlights.set("news", mark);
      clear = () => {
        if (CSS.highlights.get("news") === mark) CSS.highlights.delete("news");
      };
    } else {
      for (const el of targets) el.classList.add("news-mark");
      clear = () => {
        for (const el of targets) el.classList.remove("news-mark");
      };
    }
    timer = setTimeout(clear, 900);
  };
  const seen = new MutationObserver(look);
  seen.observe(page, { childList: true, subtree: true, attributeFilter: ["data-shown-version"] });
  // An old question can name a sentence that is no longer there.
  let timer = setTimeout(() => seen.disconnect(), 10_000);
  look();
  return () => {
    seen.disconnect();
    clearTimeout(timer);
    clear();
  };
}
