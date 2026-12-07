// История проверенной связи: предложения и решения независимого рецензента (GET /link-proposals?atom=, служба —
// amemo/link_review.py, вид _view). Служба сама отсекает пары, где хоть один конец читателю не виден.
import { useQuery } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";

export type Proposal = components["schemas"]["LinkProposalView"];
export type ProposalEnd = components["schemas"]["LinkProposalEnd"];
export type ProposalReview = Proposal["reviews"][number];
export type Veto = components["schemas"]["LinkVetoView"];

export const historyKey = (ref: string) => ["link-proposals", ref] as const;

/** Вся доступная история предложений по записи — загружается, только когда человек раскрыл «Почему». */
export function useLinkHistory(ref: string, enabled: boolean) {
  return useQuery({
    queryKey: historyKey(ref),
    queryFn: async () =>
      data(await api.GET("/link-proposals", { params: { query: { atom: ref, limit: 200 } } })),
    enabled,
    staleTime: 30_000,
  });
}

/** Атом ссылки без префикса: atm:<uuid> и голый uuid сравниваются одинаково. */
export const atomId = (ref: string) => ref.replace(/^atm:/, "");

/** Предложения, относящиеся к этой связи: по её id, а без него — по типу и концам. */
export function proposalsFor(
  items: Proposal[],
  link: { id: string; rel: string },
  self: string,
  other: string,
): Proposal[] {
  const a = atomId(self);
  const b = atomId(other);
  return items.filter(
    (p) =>
      p.link_id === link.id ||
      (p.rel === link.rel &&
        ((atomId(p.src.ref) === a && atomId(p.dst.ref) === b) ||
          (atomId(p.src.ref) === b && atomId(p.dst.ref) === a))),
  );
}
