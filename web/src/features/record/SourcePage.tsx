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
import { fileKind } from "../source/kind";
import { SourceSight, SourceState, useSource } from "../source/SourcePanel";
import type { DraftSource } from "../write/proposal";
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
  onTake?: (source: Source, sheet?: string) => void;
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
        whenMarked={(sheet) =>
          near &&
          onTake && (
            <div className="srcpage__take">
              <blockquote>{near}</blockquote>
              <button type="button" className="smallbtn" onClick={() => onTake(s, sheet)}>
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

/** A new page loses the old printed number. A sheet was checked as a whole, never by range. */
function takenPlace(s: Source, sheet: string | undefined, selectors: unknown) {
  const places = (selectors ?? []) as DraftSource["selectors"];
  const kind = fileKind(s);
  const old = places.find((p) => p.type === "page" || p.type === "slide");
  if (!sheet && (!s.page || (!old && kind !== "pdf" && kind !== "slides"))) return {};
  const type = sheet ? "sheet" : (old?.type ?? (kind === "slides" ? "slide" : "page"));
  const value = sheet ?? String(s.page);
  const next = places.filter((p) => !sheet || p.type !== "range");
  const found = next.findIndex((p) => p.type === type);
  if (found < 0) next.push({ type, value });
  else if (String(next[found]?.value) !== value) next[found] = { type, value };
  return { selectors: next as unknown as Source["selectors"] };
}

/** «Взять эту цитату»: the words of the page become the quote of the record, as a version of its own. */
export function useTakeQuote(view: View) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const submit = useSubmit();
  return function take(s: Source, sheet?: string) {
    const quote = s.anchor;
    const payload = view.payload as Record<string, unknown> & { sources?: Record<string, unknown>[] };
    const stored = payload.sources ?? [];
    const here = stored.flatMap((x, i) => (bare(String(x.object)) === bare(s.object) ? [i] : []));
    const index = view.sources.indexOf(s);
    const matches = here.filter((i) => stored[i]?.quote === s.quote);
    const at = matches.includes(index) ? index : (matches[0] ?? (here.length === 1 ? here[0] : undefined));
    if (!quote || at === undefined) return;
    const key = ["record", view.ref];
    // the page says it at once; the packet goes out after the time to undo
    const show = (from: string | undefined, next: Partial<Source>) =>
      qc.setQueryData<View>(key, (was) => {
        if (!was) return;
        const same = (x: Source) => x.object === s.object && x.quote === from;
        const n = index < 0 ? was.sources.findIndex(same) : index;
        return { ...was, sources: was.sources.map((x, i) => (i === n && same(x) ? { ...x, ...next } : x)) };
      });
    const back = () => show(quote, { quote: s.quote, verdict: s.verdict, selectors: s.selectors });
    show(s.quote, { quote, verdict: "ok", ...takenPlace(s, sheet, s.selectors) });
    const sources = stored.map((x, i) =>
      i === at ? { ...x, quote, ...takenPlace(s, sheet, x.selectors) } : x,
    );
    const words = t("page.quote_taken");
    submit(
      {
        proposals: [
          {
            target: view.target,
            payload: { ...payload, sources },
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
          say(view.ref, t("session.undone"), t("session.back"), () => take(s, sheet));
        },
        onIssues: (_, why) => {
          back();
          failed(t("write.failed", { why: why.replace(/[.!?]$/, "") }));
        },
      },
    );
  };
}
