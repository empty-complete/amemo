import { useTranslation } from "react-i18next";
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
          const label =
            item.kind === "source"
              ? `${item.source.atom} · v${item.source.number} [${item.source.start}, ${item.source.end})`
              : item.kind === "graph"
                ? t("dialogue.edges", { count: item.edges.length })
                : item.kind === "draft"
                  ? t("dialogue.draft")
                  : item.kind === "mention"
                    ? `${item.label} · ${item.id}`
                    : `${item.object} · v${item.version}`;
          return (
            <li key={JSON.stringify([label, i])} className="chat-chip">
              <span>{label}</span>
              {item.kind === "graph" && (
                <ul>
                  {item.edges.map((edge) => (
                    <li key={JSON.stringify(edge)}>
                      {edge.src} · {edge.rel} · {edge.dst}
                    </li>
                  ))}
                </ul>
              )}
              {item.kind === "source" && <q>{item.source.quote}</q>}
              {item.kind === "draft" && <q>{item.quote}</q>}
              <button
                type="button"
                aria-pressed={!!item.pinned}
                onClick={() => change(entries.map((x, j) => (j === i ? { ...x, pinned: !x.pinned } : x)))}
              >
                {t("dialogue.pin")}
              </button>
              <button type="button" onClick={() => change(entries.filter((_, j) => j !== i))}>
                {t("dialogue.remove")}
              </button>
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
