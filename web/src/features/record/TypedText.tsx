// A typed text without the record it goes into, drawn as that record would show it: of a record that is not there yet,
// or of one that is not there any more.
import { type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { deviationBatch, inputOf, nameOf } from "../team-work/deviation";
import { type Draft, type Template, toProposal } from "../write/proposal";
import { useValues } from "./Facts";
import { RecordBody, RecordTitle } from "./RecordBody";
import { sourceView } from "./typed";

type View = components["schemas"]["RecordView"];

export function TypedText({
  draft,
  forms,
  line,
  onSource,
}: {
  draft: Draft;
  forms: Template[] | undefined;
  /** Under the title. */
  line: ReactNode;
  onSource: (source: View["sources"][number]) => void;
}) {
  const lang = useTranslation().i18n.language;
  const view = useMemo(() => {
    const text = { ...draft, label: nameOf(draft) };
    const form = forms?.find((x) => x.code === draft.kind);
    const payload = draft.deviation
      ? deviationBatch(inputOf(text), lang).proposals.at(-1)?.payload
      : toProposal(text, form).proposal.payload;
    const sources = draft.sources.map((x) => sourceView(x, []));
    return { ref: "", revision: 0, status: "draft", payload, sources, about: [] } as unknown as View;
  }, [draft, forms, lang]);
  const values = useValues(view, false);
  return (
    <>
      <RecordTitle view={view} id="rec-title" />
      {line}
      <RecordBody view={view} values={values} onSource={onSource} onFile={() => {}} />
    </>
  );
}
