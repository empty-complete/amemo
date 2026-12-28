import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { z } from "zod";
import { q } from "../../api/queries";
import { recordMark, usePageName } from "../../app/tabs/names";
import { RecordPage } from "../../features/record/RecordPage";
import { type LangString, useText } from "../../ui/lang";
import { useFamily } from "../../ui/useFamily";

const Question = lazy(() => import("../../features/news/Question"));

/** The tab of a record: its title and the mark of what it speaks of. */
function useRecordName(ref: string) {
  const { text } = useText();
  const family = useFamily();
  const rec = useQuery(q.record(ref));
  const { label, kind = "" } = (rec.data?.payload ?? {}) as { label?: LangString; kind?: string };
  usePageName(text(label), recordMark(kind, family(kind)), rec.error);
}

export const Route = createFileRoute("/atom/$ref")({
  // an address of 0.1.0a19 with view=source or view=agent opens the page itself
  validateSearch: z.object({
    fromNews: z.string().optional().catch(undefined),
    question: z.string().optional().catch(undefined),
    view: z.literal("versions").optional().catch(undefined),
    revision: z.coerce.number().int().positive().optional().catch(undefined),
    /** the chosen version (its id or its short code), and the joining opened with it; or the rows of other crystals */
    at: z.string().optional().catch(undefined),
    step: z.enum(["merge", "elsewhere"]).optional().catch(undefined),
    /** the merge opened from the send window: compared from the text my version was taken from, as the send is */
    base: z.literal("taken").optional().catch(undefined),
    /** the empty field of a document's card a list of references leads to: the form opens with the cursor there */
    field: z.literal("issued").optional().catch(undefined),
  }),
  component: function AtomRoute() {
    const { ref } = Route.useParams();
    const { view, revision, at, step, base, fromNews, question } = Route.useSearch();
    useRecordName(ref);
    return (
      <>
        {fromNews && question && (
          <Suspense fallback={null}>
            <Question from={fromNews} name={question} record={ref} />
          </Suspense>
        )}
        <RecordPage recordRef={ref} view={view} revision={revision} at={at} step={step} base={base} />
      </>
    );
  },
});
