// Where the text of a record comes from (FINAL 3.6): the quote over its source for a fact, a parameter, a requirement
// and a term, then «Документ, стр. 3 ›», which opens the page beside. Only a bad verdict speaks. Attached files are the
// same lines.
import type { TFunction } from "i18next";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { usePageMemory } from "../../app/tabs/memory";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { Words } from "../review/DiffFields";
import { placeText } from "../source/SourcePanel";
import { words } from "../versions/changes";
import "./i18n/load";

type View = components["schemas"]["RecordView"];
type Source = components["schemas"]["SourceView"];
export type Attached = components["schemas"]["AttachmentView"];
type Selector = { type: string; value?: unknown; label?: string };

/** So many lines stand at once, the rest under «Ещё 4 ⌄». */
const FIRST = 3;
/** The kinds whose quote is a part of what they say. */
export const QUOTED: ReadonlySet<string> = new Set(["fact", "parameter", "requirement", "term"]);
const BAD: Record<string, string> = {
  fuzzy: "page.quote_bad",
  not_found: "page.quote_none",
  unresolved: "source.verdict.unresolved",
};

/** The same place with the words of the document that say otherwise: the page beside marks them, not the quote. */
const otherwise = (s: Source): Source => ({
  ...s,
  quote: s.refuted,
  verdict: null,
  prefix: undefined,
  suffix: undefined,
});

/** «Паспорт канатной дороги, стр. 3». */
export function sourceName(
  s: { object: string; object_name?: string | null; selectors?: unknown },
  t: TFunction,
): string {
  const places = ((s.selectors ?? []) as Selector[]).map((x) =>
    x.type === "page" ? t("page.page_n", { n: x.label ?? x.value }) : placeText([x], t),
  );
  return [s.object_name ?? s.object, ...places].filter(Boolean).join(", ");
}

/** The words of a record's source: over three lines they are cut. */
export function Quote({ text, was }: { text: string; was?: string }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLQuoteElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another quote is measured anew
  useLayoutEffect(() => {
    const el = box.current;
    if (el && !all) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [text, was, all]);
  const compared = was !== undefined && was !== text;
  return (
    <>
      <blockquote ref={box} className="rec__quote" data-cut={(!all && !compared) || undefined}>
        «{compared ? <Words pieces={words(was, text)} /> : text}»
      </blockquote>
      {long && !compared && (
        <button type="button" className="morebtn" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("page.less") : t("page.whole_quote")}
          <Icon name="down" size={14} className="turns" />
        </button>
      )}
    </>
  );
}

type Line = {
  key: string;
  name: string;
  quote: string;
  was?: string;
  bad?: string;
  /** What the document says instead of the record. */
  says?: Source;
  note?: ReactNode;
  open?: () => void;
};

export function Sources({
  view,
  base,
  about,
  onSource,
  onFile,
}: {
  view: View;
  /** The version the shown one is compared with. */
  base?: View;
  /** What stands in grey after the name of a file. */
  about?: (source: Source) => ReactNode;
  onSource: (source: Source) => void;
  onFile: (file: Attached) => void;
}) {
  const { t } = useTranslation();
  const [all, setAll] = usePageMemory("record.open.sources", false);
  const quoted = QUOTED.has(String((view.payload as { kind?: string }).kind ?? ""));
  const wasThere = new Map((base?.sources ?? []).map((s) => [sourceName(s, t), s]));
  const files = view.attachments ?? [];
  const lines: Line[] = [
    ...view.sources.map((s, i) => {
      const name = sourceName(s, t);
      const old = wasThere.get(name);
      return {
        key: `source ${i}`,
        name,
        quote: quoted ? (s.quote ?? "") : "",
        was: base && (old?.quote ?? ""),
        bad: BAD[s.verdict ?? ""],
        says: s.refuted ? otherwise(s) : undefined,
        note: about?.(s),
        open: () => onSource(s),
      };
    }),
    ...files.map((f, i) => ({ key: `file ${i}`, name: f.label, quote: "", open: () => onFile(f) })),
  ];
  // what stood there and went: only its words, struck
  const now = new Set(lines.map((line) => line.name));
  const before = base ? [...wasThere.keys(), ...(base.attachments ?? []).map((f) => f.label)] : undefined;
  const lost = (before ?? []).filter((name) => !now.has(name));
  if (!lines.length && !lost.length) return null;
  const seen = all ? lines : lines.slice(0, FIRST);
  return (
    <div className="rec__sources">
      {seen.map(({ key, name, quote, was, bad, says, note, open }) => (
        <div key={key} className="rec__source">
          {quote && <Quote text={quote} was={was} />}
          <div className="rec__from">
            <button type="button" className="golink" data-opens="source" onClick={open}>
              <Icon name="file" size={14} />
              <span>
                {before && !before.includes(name) ? <Words pieces={[{ text: name, op: "add" }]} /> : name}
              </span>
              <Icon name="chev" size={14} />
            </button>
            {note && <span className="muted">{note}</span>}
            {bad && (
              <button type="button" className="golink rec__bad" onClick={open}>
                <span>{t(bad)}</span>
                <Icon name="chev" size={14} />
              </button>
            )}
            {says && (
              <span className="rec__says">
                <button type="button" className="golink rec__bad" onClick={() => onSource(says)}>
                  <span>{t("page.source_other")}</span>
                  <Icon name="chev" size={14} />
                </button>
                <InfoTip>«{says.quote}»</InfoTip>
              </span>
            )}
          </div>
        </div>
      ))}
      {lost.map((name) => (
        <p key={name} className="rec__from">
          <Words pieces={[{ text: name, op: "del" }]} />
        </p>
      ))}
      {lines.length > FIRST && (
        <button type="button" className="morebtn" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("page.less") : t("page.more_n", { count: lines.length - FIRST })}
          <Icon name="down" size={14} className="turns" />
        </button>
      )}
    </div>
  );
}
