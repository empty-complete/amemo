// A better title that Catalyst offers for a record of one's own (enrichment: op clarify, field label). Its words are
// the last of the grey line and open the one to three variants. Only the owner takes one or keeps the title as it is.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, LocalError } from "../../api/errors";
import type { components } from "../../api/schema";
import { Icon } from "../../ui/icons";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { landOwnSaves } from "../write/afterOwnSaves";
import { deed } from "../write/deed";
import { enqueue, say } from "../write/submitQueue";
import { WRITTEN } from "../write/useSubmit";
import "./i18n/load";

type Proposal = components["schemas"]["EnrichProposal"];

/** Answered here, and the service has not heard of it yet: a reading meanwhile does not bring the words back. */
const answered = new Set<string>();

const offers = (ref: string) => ({
  queryKey: ["titles", ref],
  queryFn: async () => {
    const query = { atom: ref, state: "pending", op: "clarify" } as const;
    const { items } = data(await api.GET("/enrichment/proposals", { params: { query } }));
    // the other «clarify» mends the wording: another agent judges that one
    return items.filter((p) => p.body.field === "label" && !answered.has(p.id));
  },
});

/** The offer that waits for the owner. mine: a record of their own base that may be changed now. */
export function useTitleOffer(ref: string, mine: boolean): Proposal | undefined {
  const waiting = useQuery({ ...offers(ref), enabled: mine, retry: false }).data;
  return mine ? waiting?.[0] : undefined;
}

export function TitleOffer({ recordRef, offer }: { recordRef: string; offer: Proposal }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { queryKey } = offers(recordRef);
  const params = { path: { id: offer.id } };
  const show = () => {
    answered.delete(offer.id);
    void qc.invalidateQueries({ queryKey });
  };
  const read = () => {
    show();
    for (const key of WRITTEN) void qc.invalidateQueries({ queryKey: [key] });
  };
  const hide = () => {
    answered.add(offer.id);
    qc.setQueryData<Proposal[]>(queryKey, (now) => now?.filter((p) => p.id !== offer.id));
  };
  /** The offer was made for another text, or is answered already: said in plain words. */
  const refused = (e: unknown) => {
    read();
    const late = e instanceof ApiError && ["stale_revision", "proposal_closed"].includes(e.code ?? "");
    return late ? new LocalError(t("session.changed")) : e;
  };

  const take = (choice: number) => {
    /** The batch written last. Its taking back is a batch as well, and the next press takes back that one. */
    let last = "";
    const accept = async () => {
      await landOwnSaves(recordRef);
      try {
        const done = data(await api.POST("/enrichment/proposals/{id}/accept", { params, body: { choice } }));
        last = (done.result as { changeset_id?: string } | null)?.changeset_id ?? "";
      } catch (e) {
        throw refused(e);
      }
    };
    const turn = async () => {
      await landOwnSaves(recordRef);
      const to = { params: { path: { id: last } }, body: {} };
      const made = data(await api.POST("/changesets/{id}/revert", to));
      // somebody has written since: nothing was turned
      if (!made.restored.length) throw new LocalError(t("session.changed"));
      last = made.changeset_id;
    };
    hide();
    deed({
      ref: recordRef,
      toast: t("page.changed"),
      run: () => (last ? turn() : accept()),
      back: turn,
      onDone: read,
    });
  };

  const keep = () => {
    const words = t("page.title_kept");
    hide();
    enqueue({
      label: words,
      what: words,
      toast: words,
      kind: "",
      about: [],
      body: { proposals: [], links: [] },
      // the service knows no way back from it, so it hears of it after the time to undo
      run: async (keepalive) => {
        try {
          await api.POST("/enrichment/proposals/{id}/reject", { params, body: {}, keepalive });
        } catch (e) {
          throw refused(e);
        }
      },
      onDone: show,
      onUndo: () => {
        show();
        say(recordRef, t("session.undone"), t("session.back"), keep);
      },
    });
  };

  const words = t("page.title_offer");
  const rows = (): MenuRow[] => [
    ...(offer.body.variants as string[]).map((title, i) => ({
      id: String(i),
      label: title,
      run: () => take(i),
    })),
    { id: "keep", apart: true, label: t("page.title_keep"), run: keep },
  ];
  return (
    <StepMenu label={words} rows={rows} wide className="golink meta__ink" placement="bottom start">
      <span>{words}</span>
      <Icon name="down" size={14} />
    </StepMenu>
  );
}
