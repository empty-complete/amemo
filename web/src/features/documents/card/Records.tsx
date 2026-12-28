// The records that cite a card (literature, lit-18): «Записи: 14» and the records that quote its file, each a link to
// its page (the quotes are read there). The count is the service's (records that cite the file or hold the card); the
// list is the records that name the file in their sources, without the card itself, fifty at a time.
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import { RowGrid } from "../../../ui/RowGrid";
import { recordPath } from "../../record/ref";
import "../i18n/load";

export function Records({ card, object, count }: { card: string; object: string | null; count: number }) {
  const { t } = useTranslation();
  const list = useInfiniteQuery({
    queryKey: ["card-records", card, object],
    enabled: !!object && count > 0,
    initialPageParam: 0,
    queryFn: async ({ pageParam }) =>
      data(
        await api.GET("/documents/{id}/atoms", {
          params: { path: { id: object ?? "" }, query: pageParam ? { offset: pageParam } : {} },
        }),
      ),
    getNextPageParam: (last) => last.next ?? undefined,
  });
  if (!count) return null;
  const rows = (list.data?.pages.flatMap((p) => p.items) ?? []).filter((r) => r.id !== card);
  return (
    <section className="widget card-records" aria-labelledby="card-records-title">
      <h2 id="card-records-title">{t("docs.records", { count })}</h2>
      {rows.length > 0 && (
        <RowGrid
          links
          aria-labelledby="card-records-title"
          rows={rows.map((r) => ({ id: `atm:${r.id}`, title: r.label }))}
          open={(r, props) => <Link {...props} {...recordPath(r.id)} />}
        />
      )}
      {list.hasNextPage && (
        <button type="button" className="docs-more" onClick={() => void list.fetchNextPage()}>
          {t("docs.file.do.more")}
        </button>
      )}
      {list.error && <p role="alert">{errorText(list.error, t("chat.offline"))}</p>}
    </section>
  );
}
