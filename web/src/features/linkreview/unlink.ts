// The owner takes a link away (POST /links/{id}/withdraw) and brings it back (POST /link-vetoes/{id}/restore); what was
// taken away: GET /link-vetoes?atom=. The service checks the right itself. Whatever it answered, the lists are read
// again: the link may have changed meanwhile.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { deed } from "../write/deed";
import { failed } from "../write/submitQueue";
import { historyKey, type Veto } from "./api";

type LinkView = components["schemas"]["LinkView"];
type LangString = components["schemas"]["LangString"];

/** Отношения, которые обход предлагает и владелец может убрать (link_review.SEMANTIC_RELS). */
export const SEMANTIC_RELS = new Set([
  "answers",
  "refines",
  "example_of",
  "depends_on",
  "contradicts",
  "see_also",
]);

const vetoKey = (ref: string) => ["link-vetoes", ref] as const;

/** Владелец этой базы с правом записи — по ответу службы (session.owner). */
export function useIsOwner(): boolean {
  const session = useQuery(q.session());
  return session.data?.owner === true;
}

/** May this person take the link away here. */
export function useMayUnlink(): (link: LinkView) => boolean {
  const owner = useIsOwner();
  return (link) => owner && !link.cloud && SEMANTIC_RELS.has(link.rel);
}

function useRefresh(ref: string) {
  const qc = useQueryClient();
  return () => {
    for (const queryKey of [
      ["links", ref],
      historyKey(ref),
      vetoKey(ref),
      ["graph"],
      ["graph-roles"],
      ["graph-bridge"],
    ])
      void qc.invalidateQueries({ queryKey });
  };
}

/** The link is made again (the service brings nothing back by itself), and only then its mark goes: a refused link stays
 * among «Убранные связи» with its way back. */
async function restore(veto: string, link: { rel: string; src: string; dst: string; note?: LangString }) {
  data(await api.POST("/submit", { body: { proposals: [], links: [link] } }));
  data(await api.POST("/link-vetoes/{id}/restore", { params: { path: { id: veto } } }));
}

/** «Убрать связь»; undefined: this link is not theirs to take away here. */
export function useUnlink(ref: string): (link: LinkView | undefined) => (() => void) | undefined {
  const { t } = useTranslation();
  const may = useMayUnlink();
  const refresh = useRefresh(ref);
  return (link) => {
    if (!link || !may(link)) return undefined;
    const [src, dst] = link.direction === "out" ? [ref, link.other.ref] : [link.other.ref, ref];
    const note = link.note && typeof link.note === "object" ? { note: link.note as LangString } : {};
    return () => {
      let id = link.id;
      let veto = "";
      const words = t("session.unlinked");
      const run = async () => {
        try {
          const path = { params: { path: { id } }, body: { reason: words } };
          veto = data(await api.POST("/links/{id}/withdraw", path)).veto_id;
        } catch (e) {
          refresh();
          throw e;
        }
      };
      const back = async () => {
        try {
          await restore(veto, { rel: link.rel, src, dst, ...note });
        } catch (e) {
          refresh();
          throw e;
        }
        // it is another link now: the next «Вернуть» takes that one away
        const now = await api.GET("/records/{ref}/links", { params: { path: { ref } } }).catch(() => null);
        const made = now?.data?.find((l) => l.rel === link.rel && l.other.ref === link.other.ref);
        id = made?.id ?? id;
      };
      deed({ ref, toast: words, run, back, onDone: refresh });
    };
  };
}

/** The links the owner took away («Сведения»), and the way back for each. */
export function useGoneLinks(ref: string) {
  const { t } = useTranslation();
  const owner = useIsOwner();
  const refresh = useRefresh(ref);
  const vetoes = useQuery({
    queryKey: vetoKey(ref),
    queryFn: async () =>
      data(await api.GET("/link-vetoes", { params: { query: { atom: ref, active: true } } })),
    // служба без /link-vetoes (404) — строки просто нет
    retry: (n, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && n < 2,
    enabled: owner,
  });
  const back = async (v: Veto) => {
    try {
      await restore(v.veto_id, { rel: v.rel, src: v.src, dst: v.dst });
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    } finally {
      refresh();
    }
  };
  return { items: vetoes.data?.items ?? [], back };
}
