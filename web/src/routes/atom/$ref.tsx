import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { q } from "../../api/queries";
import { recordMark, usePageName } from "../../app/tabs/names";
import { RecordPage } from "../../features/record/RecordPage";
import { type LangString, useText } from "../../ui/lang";
import { useFamily } from "../../ui/useFamily";

/** The tab of a record: its title and the mark of what it speaks of. */
function useRecordName(ref: string) {
  const { text } = useText();
  const family = useFamily();
  const rec = useQuery(q.record(ref));
  const { label, kind = "" } = (rec.data?.payload ?? {}) as { label?: LangString; kind?: string };
  usePageName(text(label), recordMark(kind, family(kind)), rec.error);
}

export const Route = createFileRoute("/atom/$ref")({
  // view необязателен: ссылка на запись (recordPath) открывает её в виде для человека
  validateSearch: z.object({
    view: z.enum(["human", "source", "agent", "versions"]).optional().catch(undefined),
    revision: z.coerce.number().int().positive().optional().catch(undefined),
    /** the chosen dot of the screen «Версии» (a revision id) and the merge step opened from the strip */
    at: z.string().optional().catch(undefined),
    step: z.literal("merge").optional().catch(undefined),
    /** the merge opened from the send window: compared from the text my version was taken from, as the send is */
    base: z.literal("taken").optional().catch(undefined),
    /** the empty field of a document's card a list of references leads to: the form opens with the cursor there */
    field: z.literal("issued").optional().catch(undefined),
  }),
  component: function AtomRoute() {
    const { ref } = Route.useParams();
    const { view, revision, at, step, base } = Route.useSearch();
    useRecordName(ref);
    return (
      <RecordPage
        recordRef={ref}
        view={view ?? "human"}
        revision={revision}
        at={at}
        step={step}
        base={base}
      />
    );
  },
});
