// What a deviation says and how it goes out (specification 2026-12-14-amemo-team-screens-design, part 2): the record,
// its «Было» and the link between them in one packet. The form types it (DeviationForm.tsx), write/land.ts sends it.
import type { QueryClient } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { type LangString, typedString } from "../../ui/lang";
import { typedText } from "../write/drafts";
import { type Draft, emptyDraft, type LinkProposal, type Proposal } from "../write/proposal";
import { titleOf } from "../write/title";
import type { Picked } from "./RecordPick";

const SELF = "@x";
const WAS = "@was";
const TITLE_MAX = 80;

/** Первая фраза текста, не длиннее max знаков (по слову). */
export function firstSentence(text: string, max = TITLE_MAX): string {
  const line = text.trim().split(/\n/)[0] ?? "";
  const sentence = (line.match(/^.*?[.!?…](?=\s|$)/)?.[0] ?? line).replace(/[.!?…]+$/, "").trim();
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 20)).trim()}…`;
}

export type DeviationInput = {
  was: Picked;
  wasText: string;
  failed: string;
  decided: string;
  about: Picked;
  label: string;
};

/** A draft of a deviation keeps «Что не так» in its body and the name in its label; the rest lies beside them. */
export interface Deviation {
  was: Picked;
  wasText: string;
  decided: string;
  about: Picked;
  /** «Было» is typed as text. */
  text?: true;
  /** The name is typed too, and does not follow «Решили». */
  named?: true;
}
export const noDeviation = (): Deviation => ({ was: null, wasText: "", decided: "", about: null });

/** What goes out: the record of «Было» and its typed text both stay in the draft, one of them counts. */
export const inputOf = ({ deviation, body, label }: Draft): DeviationInput => {
  const { was, wasText, decided, about, text } = deviation ?? noDeviation();
  return { was: text ? null : was, wasText: text ? wasText : "", failed: body, decided, about, label };
};

/** «Отклонение» was chosen for a text begun as another kind: the text is «Что не так», and its title stays the name. */
export const toDeviation = (d: Draft): Draft => {
  const both = !!d.body.trim() && !!d.label.trim();
  const deviation: Deviation = { ...noDeviation(), ...(both ? { named: true } : {}) };
  const label = both ? d.label : "";
  return { ...emptyDraft("deviation"), label, body: d.body.trim() ? d.body : d.label, deviation };
};

export const isFile = (ref?: string | null) => !!ref?.startsWith("obj:");
/** The title a new text goes out with: the typed one, else its first typed sentence, as in the quick note. */
export const nameOf = (d: Draft) =>
  d.label.trim() ||
  (d.deviation
    ? firstSentence(d.deviation.decided) || firstSentence(d.body)
    : titleOf(typedText(d)) || titleOf(d.body));

/** Чего не хватает: первое пустое из обязательных; null — можно запомнить. */
export function missing(v: DeviationInput): "was" | "failed" | "decided" | "about" | null {
  if (!v.was && !v.wasText.trim()) return "was";
  if (!v.failed.trim()) return "failed";
  if (!v.decided.trim()) return "decided";
  if (!v.about && !v.wasText.trim()) return "about";
  return null;
}

/** Пакет отклонения: запись вида deviation, связь supersedes к «было» (к новой заметке с текстом «было» или к записи «документ» файла). */
export function deviationBatch(
  v: DeviationInput,
  lang: string,
  /** Кристалл записи «было»: отклонение пишется туда же, иначе сервер откажет (cross_crystal). */
  crystal?: string | null,
  /** «Было» — файл (документ, чертёж): его версия. Связь идёт только между записями, поэтому файл стоит за записью
   * вида «документ» с одним названием, а supersedes указывает на неё. */
  file?: { version: number; digest?: string | null } | null,
  /** Живая запись «документ» этого файла в кристалле пакета: один файл — одна запись, новая не пишется. */
  existing?: string | null,
): { proposals: Proposal[]; links: LinkProposal[]; crystal?: string } {
  const text = (s: string): LangString => typedString(s.trim(), lang);
  const fromFile = !!v.was?.ref.startsWith("obj:");
  const wasRef = v.was && !fromFile ? v.was.ref : fromFile && existing ? existing : WAS;
  const about = v.about?.ref ?? wasRef;
  const title = v.label.trim() || firstSentence(v.decided);
  const deviation: Proposal = {
    target: "atom",
    record_id: null,
    payload: {
      ref: SELF,
      kind: "deviation",
      label: text(title),
      summary_plain: text(firstSentence(v.failed, 200) || title),
      body: text(v.failed),
      description: text(v.decided),
      about: [about],
      basis: "author",
    },
  };
  const proposals: Proposal[] = [deviation];
  if (fromFile && v.was && !existing) {
    // a document is an object kind: a label and the file as its source, no page or quote asked; it is never
    // superseded, so «Было» stays the file's record
    proposals.unshift({
      target: "atom",
      record_id: null,
      payload: {
        ref: WAS,
        kind: "document",
        label: text(firstSentence(v.was.label)),
        sources: [
          {
            object: v.was.ref,
            ...(file ? { object_version: file.version } : {}),
            ...(file?.digest ? { digest: file.digest } : {}),
          },
        ],
      },
    });
  } else if (!v.was) {
    const said = v.wasText.trim();
    proposals.unshift({
      target: "atom",
      record_id: null,
      payload: {
        ref: WAS,
        kind: "note",
        label: text(firstSentence(said)),
        summary_plain: text(firstSentence(said, 200)),
        body: text(said),
        basis: "author",
      },
    });
  }
  return {
    proposals,
    links: [{ rel: "supersedes", src: SELF, dst: wasRef }],
    ...(v.was && !fromFile && crystal ? { crystal } : {}),
  };
}

const GONE = ["deprecated", "superseded", "rejected"];
/** The files of a record «документ» of this crystal, among the records that cite the file. */
export const documentsOf = (cited: { record: { ref: string; kind?: string | null } }[] = []) => {
  const found = cited.filter((c) => c.record.kind === "document").map((c) => c.record.ref);
  return [...new Set(found)].slice(0, 8);
};

/** The packet of a typed deviation, wherever its form is by now. The record it departs from names the crystal; a file
 * goes to home, where its living record «документ» is taken when there is one. */
export async function deviationPacket(qc: QueryClient, d: Draft, lang: string, home: string | null) {
  const input = { ...inputOf(d), label: nameOf(d) };
  const ref = input.was?.ref;
  if (!ref) return deviationBatch(input, lang);
  const ask = { retry: false, networkMode: "always" } as const;
  if (!isFile(ref)) {
    const was = await qc.fetchQuery({ ...q.record(ref), ...ask });
    return deviationBatch(input, lang, was.crystal?.id);
  }
  // read afresh: a deviation from this file a minute ago may have made its record
  const file = await qc.fetchQuery({ ...q.object(ref.slice(4)), ...ask, staleTime: 0 });
  const documents = await Promise.all(
    documentsOf(file.cited_by).map((doc) => qc.fetchQuery({ ...q.record(doc), ...ask }).catch(() => null)),
  );
  const last = file.versions.at(-1);
  const there = documents.find((x) => x?.crystal?.id === home && !GONE.includes(x.status));
  const version = last ? { version: last.n, digest: last.digest } : null;
  return deviationBatch(input, lang, null, version, there?.ref);
}
