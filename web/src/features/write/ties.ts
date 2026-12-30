// Links written with a text (FINAL 4.5): what was added on the page of the record and what was taken away wait in its
// draft (Draft.ties, Draft.untied) and go out when the writing ends, together with the text or alone.
import type { QueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { answerOf } from "../team-work/answer";
import { type Draft, type LinkProposal, type Tie, tieLinks } from "./proposal";
import { failed } from "./submitQueue";

type LinkView = components["schemas"]["LinkView"];
type RefLabel = Tie["other"];
type Typed = Pick<Draft, "ties" | "untied">;

/** A typed link as one of the page: its id begins with «@», there is nothing yet to ask about it. */
const viewOf = ({ rel, incoming, other }: Tie): LinkView => ({
  id: `@${rel} ${other.ref}`,
  rel,
  direction: incoming ? "in" : "out",
  other,
  created_at: new Date().toISOString(),
  review_class: "manual",
});

/** How a record is tied on the page of another one: a decision answers its question, all else is «Связано с». */
export function tieTo(other: RefLabel, kind: string, links: readonly LinkView[]): Tie {
  if (kind === "question" && other.kind === "decision" && !answerOf(links))
    return { rel: "answers", incoming: true, other };
  return { rel: kind === "decision" && other.kind === "question" ? "answers" : "see_also", other };
}

/** The links of a record with the typed ones among them; those taken away are left out, or stay (keep) to be struck. */
export function linksOver(links: readonly LinkView[], typed: Typed | null, keep = false): LinkView[] {
  if (!typed) return [...links];
  const off = new Set(typed.untied?.map((x) => x.id));
  const there = keep ? [...links] : links.filter((l) => !off.has(l.id));
  const views = (typed.ties ?? []).map(viewOf);
  const known = (x: LinkView) =>
    there.some((l) => l.rel === x.rel && l.direction === x.direction && l.other.ref === x.other.ref);
  return [...there, ...views.filter((x) => !known(x))];
}

/** The typed links without those a packet has written. */
export const tiesLeft = (ref: string, ties: Tie[] = [], sent: readonly LinkProposal[]) =>
  ties.filter((tie) => {
    const [link] = tieLinks(ref, [tie]);
    return !sent.some((x) => x.src === link?.src && x.dst === link.dst && x.rel === link.rel);
  });

/** Takes away what was taken away in the session. One that is not there any more is as the person wants it. */
export async function untie({ untied = [] }: Typed, keepalive = false) {
  for (const { id } of untied) {
    const body = { reason: i18n.t("session.unlinked") };
    try {
      data(await api.POST("/links/{id}/withdraw", { params: { path: { id } }, body, keepalive }));
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 404) throw e;
    }
  }
}

/** After the text went into the record: its links as they were typed, on the page at once and then of the service.
 * untied: the service has taken them away already. */
export async function settleLinks(qc: QueryClient, ref: string, typed: Typed, untied = false) {
  const { queryKey } = q.links(ref);
  await qc.cancelQueries({ queryKey });
  qc.setQueryData<LinkView[]>(queryKey, (now) => now && linksOver(now, typed));
  try {
    if (!untied) await untie(typed);
  } catch (e) {
    const why = errorText(e, i18n.t("region.offline"));
    failed(i18n.t("write.refused", { what: i18n.t("session.not_unlinked"), why }));
  }
  await qc.invalidateQueries({ queryKey });
}
