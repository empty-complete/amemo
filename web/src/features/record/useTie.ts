import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { failed, say } from "../write/submitQueue";
import { useSubmit } from "../write/useSubmit";
import type { LinkView } from "./grouping";
import type { Picked } from "./PickRecord";

/** A link that is not written yet, or that no link of the base stands for: nothing to ask or to take away. */
export const unwritten = (link: LinkView) => link.id.startsWith("@");

/** «Связать»: the link stands on the page at once and goes out after the time to undo («Связано · Отменить»). */
export function useTie(view: { ref: string; crystal?: components["schemas"]["CrystalRef"] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const submit = useSubmit();
  return function tie(other: Picked, rel = "see_also", incoming = false) {
    const link: LinkView = {
      id: `@${rel} ${other.ref}`,
      rel,
      direction: incoming ? "in" : "out",
      other,
      created_at: new Date().toISOString(),
      review_class: "manual",
    };
    const key = ["links", view.ref];
    const off = () => qc.setQueryData<LinkView[]>(key, (now) => now?.filter((l) => l.id !== link.id));
    qc.setQueryData<LinkView[]>(key, (now) => [...(now ?? []), link]);
    const [src, dst] = incoming ? [other.ref, view.ref] : [view.ref, other.ref];
    const words = t("page.linked");
    submit(
      { proposals: [], links: [{ rel, src, dst }], crystal: view.crystal?.id },
      {
        label: words,
        what: words,
        toast: words,
        kind: "",
        about: [],
        onUndo: () => {
          off();
          say(view.ref, t("session.undone"), t("session.back"), () => tie(other, rel, incoming));
        },
        onIssues: (_, why) => {
          off();
          failed(t("write.failed", { why: why.replace(/[.!?]$/, "") }));
        },
      },
    );
  };
}
