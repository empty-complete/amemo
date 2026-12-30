// The records that quote the file of a document (literature, lit-18): fifty at a time, without the card itself.
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import { Icon } from "../../../ui/icons";
import { RowGrid } from "../../../ui/RowGrid";
import { recordPath } from "../../record/ref";
import "../i18n/load";

/** What stands in the place of the rows while they are asked. */
const WAIT = 3;

export function Records({ card, object, count }: { card: string; object: string; count: number }) {
  const { t } = useTranslation();
  const list = useInfiniteQuery({
    queryKey: ["card-records", card, object],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) =>
      data(
        await api.GET("/documents/{id}/atoms", {
          params: { path: { id: object }, query: pageParam ? { offset: pageParam } : {} },
        }),
      ),
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const rows = (list.data?.pages.flatMap((p) => p.items) ?? []).filter((r) => r.id !== card);
  return (
    <div>
      <RowGrid
        links
        aria-label={t("docs.quoted")}
        rows={rows.map((r) => ({ id: `atm:${r.id}`, title: r.label }))}
        wait={list.isPending ? WAIT : 0}
        open={(r, props) => <Link {...props} {...recordPath(r.id)} />}
      />
      {list.hasNextPage && (
        <button type="button" className="morebtn" onClick={() => void list.fetchNextPage()}>
          {t("page.more_n", { count: Math.max(count - rows.length, 1) })}
          <Icon name="down" size={14} />
        </button>
      )}
      {list.error && <p role="alert">{errorText(list.error, t("chat.offline"))}</p>}
    </div>
  );
}
