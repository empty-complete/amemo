// «Источник» in the panel of a record (FINAL 5.1): the page itself with the quote on it. A press on the page
// opens the document. Under a quote that does not match: the words that stand there, to take instead of it.
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { attachmentUrl } from "../../api/queries";
import type { components } from "../../api/schema";
import { openBeside } from "../../app/tabs/deeds";
import { useDocumentNames } from "../source/documentNames";
import { SourceSight, SourceState, useSource } from "../source/SourcePanel";
import { failed, say } from "../write/submitQueue";
import { useSubmit } from "../write/useSubmit";
import type { Attached } from "./Sources";
import "./i18n/load";

type View = components["schemas"]["RecordView"];
type Source = components["schemas"]["SourceView"];

/** The id of a file without its prefix. */
export const bare = (object: string) => object.replace(/^obj:/, "");

/** A verdict that needs no word here: the page shows the quote, or its nearest words. */
const QUIET = new Set<Source["verdict"]>([null, "ok", "moved", "fuzzy"]);

/** An attached file as a source without a quote. */
const asSource = (file: Attached): Source =>
  ({
    object: bare(file.object),
    object_version: file.object_version,
    object_name: file.label,
    media_type: file.media_type ?? undefined,
    selectors: [],
    verdict: null,
  }) as Source;

export function SourcePage({
  lead,
  source,
  file,
  onTake,
  onAsk,
}: {
  /** The first row: the name of the document. */
  lead?: ReactNode;
  source?: Source;
  /** An attached file, in the place of a source. */
  file?: Attached;
  /** «Взять эту цитату»: absent when the person may not write now. */
  onTake?: (source: Source) => void;
  /** The attached file goes to Catalyst's talk. */
  onAsk?: (file: Attached) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const router = useRouter();
  const s = source ?? (file && asSource(file));
  const seen = useSource(s);
  const documentName = useDocumentNames(s ? [s] : []);
  if (!s) return null;
  const now = file ? { ...seen, gone: false, changed: false, away: false } : seen;
  const near = s.verdict === "fuzzy" ? s.anchor : undefined;
  const to = { to: "/object/$id", params: { id: s.object } } as const;
  const name = documentName(s);
  const open = (behind: boolean) =>
    behind ? openBeside(router.buildLocation(to).publicHref, { name, mark: "file" }) : void navigate(to);
  return (
    <div className="srcpage">
      {lead}
      <SourceState s={s} now={now} quiet={QUIET.has(s.verdict)} />
      <SourceSight
        s={s}
        now={now}
        name={JSON.stringify([s.object, s.object_version, s.selectors, near])}
        whenMarked={
          near &&
          onTake && (
            <div className="srcpage__take">
              <blockquote>{near}</blockquote>
              <button type="button" className="smallbtn" onClick={() => onTake(s)}>
                {t("page.quote_take")}
              </button>
            </div>
          )
        }
        at={file && attachmentUrl(s.object, file.object_version)}
        onOpen={open}
      />
      {file && onAsk && (
        <button type="button" className="smallbtn" onClick={() => onAsk(file)}>
          {t("dialogue.ask")}
        </button>
      )}
    </div>
  );
}

/** «Взять эту цитату»: the words of the page become the quote of the record, as a version of its own. */
export function useTakeQuote(view: View) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const submit = useSubmit();
  return function take(s: Source) {
    const quote = s.anchor;
    const payload = view.payload as Record<string, unknown> & { sources?: Record<string, unknown>[] };
    const stored = payload.sources ?? [];
    const here = stored.flatMap((x, i) => (bare(String(x.object)) === bare(s.object) ? [i] : []));
    const at = here.find((i) => stored[i]?.quote === s.quote) ?? (here.length === 1 ? here[0] : undefined);
    if (!quote || at === undefined) return;
    const key = ["record", view.ref];
    // the page says it at once; the packet goes out after the time to undo
    const show = (from: string | undefined, next: Partial<Source>) =>
      qc.setQueryData<View>(key, (was) => {
        const same = (x: Source) => x.object === s.object && x.quote === from;
        return was && { ...was, sources: was.sources.map((x) => (same(x) ? { ...x, ...next } : x)) };
      });
    const back = () => show(quote, { quote: s.quote, verdict: s.verdict });
    show(s.quote, { quote, verdict: "ok" });
    const words = t("page.quote_taken");
    submit(
      {
        proposals: [
          {
            target: view.target,
            payload: { ...payload, sources: stored.map((x, i) => (i === at ? { ...x, quote } : x)) },
            record_id: view.ref.replace(/^(atm|ent):/, ""),
            base_revision: view.revision,
          },
        ],
      },
      {
        label: words,
        what: words,
        toast: words,
        kind: "",
        about: [],
        onUndo: () => {
          back();
          say(view.ref, t("session.undone"), t("session.back"), () => take(s));
        },
        onIssues: (_, why) => {
          back();
          failed(t("write.failed", { why: why.replace(/[.!?]$/, "") }));
        },
      },
    );
  };
}
