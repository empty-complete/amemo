import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { usePagePlace } from "../../app/tabs/memory";
import { pageOf, tabs } from "../../app/tabs/store";
import { Cure } from "../../ui/Cure";
import "./i18n/load";

/** «Не открылось · Повторить», in the place of what did not come; «Обновить» for a window out of date. */
export function Failed({ retry, text }: { retry: () => void; text?: string }) {
  const { t } = useTranslation();
  const words = text ?? t("page.failed");
  return (
    <p className="muted page__failed" role="alert">
      {words} <Cure text={words} retry={retry} variant="outline" />
    </p>
  );
}

/** A name already read in this tab or a list, without another request. Never used after access was denied. */
export function KnownTitle({ recordRef }: { recordRef: string }) {
  const { __TSR_key: key } = usePagePlace();
  const qc = useQueryClient();
  type Name = { ref: string; label: string };
  type List = { items?: Name[]; pages?: List[] };
  const heading = (title: string) => <h1 className="rec__title">{title}</h1>;
  for (const [, list] of qc.getQueriesData<List>({ queryKey: ["records"] })) {
    for (const page of list?.pages ?? [list]) {
      const row = page?.items?.find((x) => x.ref === recordRef);
      if (row?.label) return heading(row.label);
    }
  }
  for (const [, links] of qc.getQueriesData<{ other: Name }[]>({ queryKey: ["links"] })) {
    const row = links?.find((x) => x.other.ref === recordRef);
    if (row?.other.label) return heading(row.other.label);
  }
  // An existing tab can still bear the name of its previous page.
  const tab = tabs.get().tabs.find((x) => x.entries.length === 1 && pageOf(x).state.__TSR_key === key);
  return key && tab?.name ? heading(tab.name) : null;
}
