import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import type { Entry } from "./context";

export function ContextChips({
  entries,
  change,
  refresh,
  visible,
}: {
  visible: boolean;
  entries: readonly Entry[];
  change: (entries: Entry[]) => void;
  refresh: () => void;
}) {
  const { t } = useTranslation();
  if (!visible) return null;
  const sourceOf = (id: string) => entries.some((e) => e.kind === "source" && e.source.atom === id);
  // a picked record is one chip: its mention stands behind its source and goes with it
  const shadow = (e: Entry) =>
    e.kind === "mention" && (e.type === "atom" || e.type === "object") && sourceOf(e.id);
  // a record whose text stands in two fields is one chip too: its description goes along with its body
  const second = (i: number) => {
    const [a, b] = [entries[i - 1], entries[i]];
    return (
      a?.kind === "source" &&
      b?.kind === "source" &&
      a.source.atom === b.source.atom &&
      a.source.revision === b.source.revision &&
      a.source.field === "body" &&
      b.source.field === "description" &&
      a.source.start === 0 &&
      b.source.start === 0 &&
      !a.wholeAtom === !b.wholeAtom
    );
  };
  const inChip = (i: number, j: number) => j === i || (j === i + 1 && second(j));
  const remove = (i: number) => {
    const gone = entries[i];
    let next = entries.filter((_, j) => !inChip(i, j));
    if (gone?.kind === "source") {
      const id = gone.source.atom;
      if (!next.some((e) => e.kind === "source" && e.source.atom === id))
        next = next.filter(
          (e) => !(e.kind === "mention" && (e.type === "atom" || e.type === "object") && e.id === id),
        );
      // a file is read only through the crystal of its record: without a record its chips go too
      if (!next.some((e) => e.kind === "source")) next = next.filter((e) => e.kind !== "document");
    }
    change(next);
  };
  return (
    <section aria-label={t("dialogue.context")}>
      <ul className="chat-chips">
        {entries.map((item, i) => {
          if (shadow(item) || second(i)) return null;
          // titles and names, never ids, versions or character ranges
          const label =
            item.kind === "source"
              ? item.title || t("dialogue.record")
              : item.kind === "graph"
                ? t("dialogue.edges", { count: item.edges.length })
                : item.kind === "draft"
                  ? t("dialogue.draft")
                  : item.kind === "mention"
                    ? item.label
                    : item.name || t("dialogue.file");
          return (
            <li key={JSON.stringify([label, i])} className="chat-chip">
              <span>{label}</span>
              {item.kind === "graph" && (
                <ul>
                  {item.edges.map((edge) => (
                    <li key={JSON.stringify(edge)}>
                      {[
                        item.titles?.[edge.src] ?? t("dialogue.record"),
                        t(`record.rel.${edge.rel}`, {
                          defaultValue: t("dialogue.link"),
                        }),
                        item.titles?.[edge.dst] ?? t("dialogue.record"),
                      ].join(" · ")}
                    </li>
                  ))}
                </ul>
              )}
              {entries.map(
                (e, j) => e.kind === "source" && inChip(i, j) && <q key={e.source.field}>{e.source.quote}</q>,
              )}
              {item.kind === "draft" && <q>{item.quote}</q>}
              {/* icons with their names for the reader, not words run into the title */}
              <IconButton
                icon="lock"
                label={t("dialogue.pin")}
                aria-pressed={!!item.pinned}
                className="chat-chip__tool"
                onPress={() =>
                  change(entries.map((x, j) => (inChip(i, j) ? { ...x, pinned: !item.pinned } : x)))
                }
              />
              <IconButton
                icon="cross"
                label={t("dialogue.remove")}
                className="chat-chip__tool"
                onPress={() => remove(i)}
              />
            </li>
          );
        })}
      </ul>
      <button className="chat-textbtn" type="button" onClick={refresh}>
        {t("dialogue.refresh")}
      </button>
    </section>
  );
}
