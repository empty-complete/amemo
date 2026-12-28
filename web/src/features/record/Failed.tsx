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
  const tab = key && tabs.get().tabs.find((x) => pageOf(x).state.__TSR_key === key);
  type List = { items?: { ref: string; label: string }[]; pages?: List[] };
  let title = tab && tab.name;
  for (const [, list] of qc.getQueriesData<List>({ queryKey: ["records"] })) {
    if (title) break;
    for (const page of list?.pages ?? [list]) {
      title = page?.items?.find((x) => x.ref === recordRef)?.label;
      if (title) break;
    }
  }
  return title ? <h1 className="rec__title">{title}</h1> : null;
}
