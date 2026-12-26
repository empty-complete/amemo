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
  return (
    <section aria-label={t("dialogue.context")}>
      <ul className="chat-chips">
        {entries.map((item, i) => {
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
              {item.kind === "source" && <q>{item.source.quote}</q>}
              {item.kind === "draft" && <q>{item.quote}</q>}
              {/* icons with their names for the reader, not words run into the title */}
              <IconButton
                icon="lock"
                label={t("dialogue.pin")}
                aria-pressed={!!item.pinned}
                className="chat-chip__tool"
                onPress={() => change(entries.map((x, j) => (j === i ? { ...x, pinned: !x.pinned } : x)))}
              />
              <IconButton
                icon="cross"
                label={t("dialogue.remove")}
                className="chat-chip__tool"
                onPress={() => change(entries.filter((_, j) => j !== i))}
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
