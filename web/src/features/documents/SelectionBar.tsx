// The bar of chosen rows on «Документы» (lit-17b): «Выбрано: 3», the actions, and «Снять». Each action is a file in
// ./actions (plan, rule 3.2) exporting Action and its order; Action shows nothing when it does not apply to the
// chosen rows. Later parts («В сети», «Каталист», «Экспорт», «Список») add their files there, editing no other.
import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import type { DocumentRowData } from "./useDocuments";
import "./i18n/load";

export type ActionProps = {
  /** The chosen rows, in the order of the list. */
  rows: DocumentRowData[];
  /** Called after an action changed the rows: the choice is cleared and the list asked again. */
  done: () => void;
};

const ACTIONS = Object.entries(
  import.meta.glob<{ Action: ComponentType<ActionProps>; order: number }>("./actions/*.tsx", { eager: true }),
)
  .sort(([a, x], [b, y]) => x.order - y.order || a.localeCompare(b))
  .map(([path, m]) => ({ path, Action: m.Action }));

export function SelectionBar({ rows, done, clear }: ActionProps & { clear: () => void }) {
  const { t } = useTranslation();
  if (!rows.length) return null;
  return (
    <section className="docs-select" aria-label={t("docs.selected", { count: rows.length })}>
      <span className="docs-select__count">{t("docs.selected", { count: rows.length })}</span>
      {ACTIONS.map(({ path, Action }) => (
        <Action key={path} rows={rows} done={done} />
      ))}
      <IconButton icon="cross" label={t("docs.do.clear")} onPress={clear} />
    </section>
  );
}
