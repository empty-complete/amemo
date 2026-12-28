import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { RecordPage } from "../../features/record/RecordPage";

export const Route = createFileRoute("/atom/$ref")({
  // an address of 0.1.0a19 with view=source or view=agent opens the page itself
  validateSearch: z.object({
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
    const { view, revision, at, step, base } = Route.useSearch();
    return <RecordPage recordRef={ref} view={view} revision={revision} at={at} step={step} base={base} />;
  },
});
