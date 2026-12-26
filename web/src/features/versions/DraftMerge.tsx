// «Продолжить» after a draft conflict: the draft, the revision it started from and the text saved since are merged
// as three texts (POST versions/draft/preview); places both changed are chosen in the same merge step as versions.
// Nothing is written here: the merged body goes back to the editor and the ordinary save sends it against the
// current revision, so the other person's change is never replaced by the stale draft.
import { MergeStep } from "./MergeStep";
import "./i18n/load";
import "./versions.css";

export function DraftMerge({
  recordRef,
  base,
  payload,
  otherName,
  onMerged,
  onCancel,
}: {
  recordRef: string;
  /** The revision the draft started from */
  base: string;
  /** The draft body as it would be submitted */
  payload: Record<string, unknown>;
  /** How the saved text is named next to «Моё» */
  otherName: string;
  onMerged: (payload: Record<string, unknown>, current: string) => void;
  onCancel: () => void;
}) {
  return (
    <MergeStep
      aim={{ kind: "draft", recordRef, base, payload, otherName, onMerged }}
      crystal=""
      onDone={() => {}}
      onCancel={onCancel}
    />
  );
}
