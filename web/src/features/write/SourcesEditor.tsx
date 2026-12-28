import { useQueries, useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { Icon } from "../../ui/icons";
import { RowsMove } from "../../ui/motion/RowsMove";
import { Select } from "../../ui/Select";
import { DocumentActions } from "../source/DocumentActions";
import { fileType, placeText } from "../source/SourcePanel";
import { cardsFor } from "../source/toRecord";
import type { DraftSource } from "./proposal";

/** «Ближайшее в файле: «…»» из замечания уровня 2 — то, что можно взять цитатой одним нажатием. */
const near = (m?: string) => m?.match(/«([^»]+)»/)?.[1];

/** The names of the documents of typed sources: a text may bring a source with nothing but the id of its file. */
export function useDocumentNames(sources: DraftSource[]): string[] {
  const { t } = useTranslation();
  const known = (s: DraftSource) => s.edition_label ?? s.object_name;
  const files = useQueries({
    queries: sources.map((s) => ({
      ...q.object(s.object.replace(/^obj:/, "")),
      enabled: !!s.object && !known(s),
    })),
  });
  return sources.map((s, i) => {
    const file = files[i]?.data;
    return known(s) ?? file?.original_name ?? file?.url ?? s.identifier ?? t("edit.source_card");
  });
}

/** Several cards hold the file of a quote (two entries of a list of references with one PDF, literature 5.9 and 6.10):
 * the person says which work it is of. With one card the service takes it itself, and nothing is asked. */
export function WhichDocument({
  source,
  onChange,
}: {
  source: DraftSource;
  onChange: (s: DraftSource) => void;
}) {
  const { t } = useTranslation();
  const page = source.selectors.find((x) => x.type === "page")?.value;
  // a saved source already names its card; one named in this draft (edition_label) may still be changed
  const asked = !!source.object && (!source.edition || !!source.edition_label);
  const file = useQuery({ ...q.object(source.object), enabled: asked });
  const cards = cardsFor(file.data?.cards, page && /^\d+$/.test(page) ? Number(page) : undefined);
  if (!asked || cards.length < 2) return null;
  return (
    <Select
      label={t("edit.source_card")}
      value={source.edition ?? ""}
      onChange={(id) => {
        const { edition: _id, edition_label: _label, ...rest } = source;
        const card = cards.find((c) => c.id === id);
        onChange(card ? { ...rest, edition: card.id, edition_label: card.short || card.label } : rest);
      }}
    >
      <option value="">{t("edit.source_card_which")}</option>
      {cards.map((c) => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
    </Select>
  );
}

/** What is wrong with a quote, and the words that stand in the file near it: a press takes them. */
export function SourceIssue({ text, onTake }: { text: string; onTake: (quote: string) => void }) {
  const { t } = useTranslation();
  const words = near(text);
  return (
    <span className="fielderr" role="alert">
      {text}
      {words && (
        <button type="button" className="addprop" onClick={() => onTake(words)}>
          {t("pick.take")}
        </button>
      )}
    </span>
  );
}

/** Источники новой записи: карточки с крестиком; «+ Источник» — SourcePicker. */
export function SourcesEditor({
  sources,
  issues,
  onChange,
  onAdd,
}: {
  sources: DraftSource[];
  issues: Record<number, string>;
  onChange: (s: DraftSource[]) => void;
  onAdd?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const names = useDocumentNames(sources);
  const list = useRef<HTMLUListElement>(null);
  const keyOf = (s: DraftSource) => `${s.object || s.identifier}-${JSON.stringify(s.selectors)}`;
  return (
    <section className="widget" aria-label={t("record.sources")}>
      <h2>{t("record.sources")}</h2>
      <ul ref={list} className="srcs">
        <RowsMove list={list} order={sources.map(keyOf).join(" ")} />
        {sources.map((s, i) => (
          <li key={keyOf(s)} className="src src--edit" data-invalid={issues[i] ? true : undefined}>
            <span className="ft" aria-hidden="true">
              {fileType(
                { object_name: s.object_name ?? names[i], media_type: s.media_type ?? undefined },
                i18n.language,
              )}
            </span>
            <span className="src__main">
              <span className="name">{names[i]}</span>
              <span className="place">
                {[placeText(s.selectors, t), t("source.version", { n: s.object_version })]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              <WhichDocument
                source={s}
                onChange={(next) => onChange(sources.map((x, j) => (j === i ? next : x)))}
              />
              {s.object && <DocumentActions id={s.object.replace(/^obj:/, "")} />}
              {s.quote && <q>{s.quote}</q>}
              {issues[i] && (
                <SourceIssue
                  text={issues[i]}
                  onTake={(quote) => onChange(sources.map((x, j) => (j === i ? { ...x, quote } : x)))}
                />
              )}
            </span>
            <button
              type="button"
              className="iconbtn"
              aria-label={t("edit.remove", { what: names[i] })}
              onClick={() => onChange(sources.filter((_, j) => j !== i))}
            >
              <Icon name="cross" size={12} />
            </button>
          </li>
        ))}
      </ul>
      {onAdd && (
        <button type="button" className="addprop" onClick={onAdd} aria-label={t("edit.add_source_full")}>
          <Icon name="plus" size={14} />
          {t("edit.add_source")}
        </button>
      )}
    </section>
  );
}
