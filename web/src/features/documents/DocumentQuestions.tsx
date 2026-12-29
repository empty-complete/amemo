// The queue contains other kinds of duplicates too. Only pairs of document cards belong here.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { attachmentUrl, q } from "../../api/queries";
import {
  markDistinct,
  mergeRecords,
  refreshAfterMerge,
  undoMerge,
  withdrawDistinct,
} from "../../api/queries/duplicates";
import type { components } from "../../api/schema";
import { useStays } from "../../ui/Leaving";
import { More } from "../../ui/More";
import { Radios } from "../../ui/Radios";
import { RegionState } from "../../ui/RegionState";
import { Window, WindowFoot } from "../../ui/Window";
import { arriveCorrection } from "../record/arrival";
import { recordPath } from "../record/ref";
import { Fault } from "../settings/Row";
import { enqueue, failed, noAnswer, remark, say, undo, usePending } from "../write/submitQueue";
import { useSubmit } from "../write/useSubmit";
import { names, nameText, yearOf } from "./card/bib";
import { type DocumentCard, useDocument } from "./card/query";
import { type Cited, correctedSources, correctedWords } from "./changedQuote";
import { askRowsAgain } from "./useDocuments";
import "./i18n/load";

type Kind = "duplicates" | "changed";
type Item = components["schemas"]["ReviewItem"];
type View = components["schemas"]["ReviewItemView"];

async function queue(kind: Kind) {
  const items: Item[] = [];
  let cursor: string | undefined;
  do {
    const reason = kind === "duplicates" ? "duplicate" : "source_changed";
    const page = data(
      await api.GET("/review/queue", { params: { query: { state: "open", who: "all", reason, cursor } } }),
    );
    for (const item of page.items)
      if (kind === "changed" || item.kind_or_class === "document" || item.kind_or_class === "edition")
        items.push(item);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return items;
}

export default function DocumentQuestions({ kind, close }: { kind: Kind; close: () => void }) {
  const { t } = useTranslation();
  const list = useQuery({ queryKey: ["document-questions", kind], queryFn: () => queue(kind), gcTime: 0 });
  const title = useRef<HTMLSpanElement>(null);
  const [answered, setAnswered] = useState<string[]>([]);
  const rows = list.data?.filter((item) => !answered.includes(item.id));
  const pair = kind === "duplicates";
  const current = rows?.[0];
  const finished = pair && rows?.length === 0;
  const heading = finished ? "empty" : pair ? "title" : "changed";
  const focus = pair && current?.id;
  useEffect(() => {
    if (focus || finished) title.current?.focus();
  }, [focus, finished]);
  return (
    <Window
      title={
        <span ref={title} tabIndex={-1}>
          {t(`docs.pair.${heading}`)}
        </span>
      }
      className={finished ? "modal" : "modal docs-questions"}
      onOpenChange={(open) => !open && close()}
    >
      {list.isPending && <RegionState state="loading" />}
      {list.error && <Fault role="alert">{errorText(list.error, t("region.offline"))}</Fault>}
      {pair && current && (
        <Pair
          key={current.id}
          item={current}
          index={answered.length + 1}
          total={answered.length + (rows?.length ?? 0)}
          skip={() => setAnswered((old) => [...old, current.id])}
          next={(done) => {
            setAnswered((old) => (done ? [...old, current.id] : old.filter((id) => id !== current.id)));
            void list.refetch();
          }}
        />
      )}
      {!pair && rows?.map((row) => <Changed key={row.id} item={row} />)}
      {(!pair || finished) && (
        <WindowFoot>
          <Button size="sm" variant="outline" onPress={close}>
            {t("docs.page.done")}
          </Button>
        </WindowFoot>
      )}
    </Window>
  );
}

function Pair({
  item,
  index,
  total,
  skip,
  next,
}: {
  item: Item;
  index: number;
  total: number;
  skip: () => void;
  next: (done: boolean) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [keep, setKeep] = useState<string>();
  const view = useQuery(q.reviewItem(item.id));
  const a = item.ref;
  const b = view.data?.pair?.other.ref ?? "";
  const first = useDocument(a, true);
  const second = useDocument(b, !!b);
  const both = !!first.data?.files.length && !!second.data?.files.length;
  const survivor = keep ?? ((first.data?.records ?? 0) >= (second.data?.records ?? 0) ? a : b);
  const retired = survivor === a ? b : a;
  const answer = useMutation({
    mutationFn: async (merge: boolean) => {
      if (!merge) {
        const { id } = await markDistinct({ a, b, review_item: item.id });
        return { text: t("docs.pair.different"), undo: id ? () => withdrawDistinct(id) : null };
      }
      const preview = data(await api.GET("/merges/preview", { params: { query: { survivor, retired } } }));
      const choices: Record<string, "survivor"> = {};
      for (const c of preview.conflicts ?? []) choices[c.field] = "survivor";
      const result = await mergeRecords({ survivor, retired, choices, review_item: item.id });
      return { text: t("docs.pair.merged"), undo: () => undoMerge(result.id) };
    },
    onSuccess: ({ text, undo }) => {
      if (undo)
        say(item.id, text, t("write.undo"), async () => {
          try {
            await undo();
            refreshAfterMerge(client);
            next(false);
          } catch (e) {
            failed(errorText(e, t("region.offline")));
          }
        });
      else remark(text);
      next(true);
      for (const key of ["documents", "document-card", "record", "review-items", "needs"])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
  const error = view.error ?? first.error ?? second.error;
  const missing = (error instanceof ApiError && error.status === 404) || (!!view.data && !b);
  useEffect(() => {
    if (missing) skip();
  }, [missing, skip]);
  if (missing) return null;
  if (error) return <Fault role="alert">{errorText(error, t("region.offline"))}</Fault>;
  if (!first.data || !second.data) return <RegionState state="loading" />;
  const values = (card: DocumentCard) => [
    card.label,
    names(card.bib.author).map(nameText).join(", "),
    yearOf(card.bib),
    card.files.map((file) => file.name).join(", "),
    String(card.records),
  ];
  const left = values(first.data);
  const right = values(second.data);
  const progress = total > 1 ? t("docs.care.progress", { done: index, total }) : "";
  const note = [progress, both && t("docs.pair.both")].filter(Boolean).join(" · ");
  const choose = t("docs.pair.keep");
  return (
    <>
      {note && <p className="muted">{note}</p>}
      <Radios row label={t("docs.pair.title")} value={survivor} onChange={(v) => setKeep(v)}>
        {(radio) => (
          <table className="docs-compare">
            <thead>
              <tr>
                <th />
                {[a, b].map((ref) => (
                  <th key={ref} scope="col">
                    {radio({
                      value: ref,
                      label: choose,
                      said: `${choose} · ${ref === a ? left[0] : right[0]}`,
                      disabled: answer.isPending,
                    })}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {["name", "authors", "year", "file", "records"].map((key, i) => {
                if (!left[i] && !right[i]) return null;
                return (
                  <tr key={key} data-diff={left[i] !== right[i] || undefined}>
                    <th scope="row">{t(`docs.pair.${key}`)}</th>
                    <td>{left[i] || "—"}</td>
                    <td>{right[i] || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Radios>
      {answer.error && <Fault role="alert">{errorText(answer.error, t("region.offline"))}</Fault>}
      <WindowFoot>
        <Button
          size="sm"
          variant="outline"
          isDisabled={answer.isPending}
          onPress={() => answer.mutate(false)}
        >
          {t("docs.pair.distinct")}
        </Button>
        <Button size="sm" isDisabled={answer.isPending} onPress={() => answer.mutate(true)}>
          {t("docs.pair.merge")}
        </Button>
      </WindowFoot>
    </>
  );
}

function Changed({ item }: { item: Item }) {
  const query = useQuery(q.reviewItem(item.id));
  const { t } = useTranslation();
  if (query.error) return <Fault role="alert">{errorText(query.error, t("region.offline"))}</Fault>;
  if (!query.data) return <RegionState state="loading" />;
  return <Quotes view={query.data} />;
}

function Quotes({ view }: { view: View }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const submit = useSubmit();
  const [answer, setAnswer] = useState<{ id: string; text: string }>();
  const stays = useStays();
  const present = useRef(stays);
  useLayoutEffect(() => {
    present.current = stays;
    return () => {
      present.current = false;
    };
  }, [stays]);
  const pending = usePending().find((p) => p.id === answer?.id);
  const back = t("docs.page.back");
  const { item, record, changed_quotes: quotes = [] } = view;
  const navigate = useNavigate();
  const payload = record.payload as Cited;
  const sources = payload.sources ?? [];
  const next = correctedSources(sources, quotes);
  const edit = () => {
    arriveCorrection({ ref: record.ref, revision: record.revision, sources: next });
    void navigate(recordPath(record.ref));
  };
  const correct = () => {
    const words = correctedWords(payload, quotes);
    if (!words || quotes.some((q) => next[q.position] === sources[q.position])) return edit();
    const text = t("docs.pair.corrected");
    const toast = t("docs.pair.correct");
    const id = submit(
      {
        proposals: [
          {
            target: record.target,
            record_id: record.ref.slice(4),
            base_revision: record.revision,
            payload: { ...words, sources: next },
          },
        ],
      },
      {
        label: text,
        what: text,
        toast,
        button: back,
        onUndo: () => setAnswer(undefined),
        kind: "",
        about: [],
        onDone: () => {
          setAnswer({ id: "", text });
          remark(text);
          void askRowsAgain(client);
        },
        onIssues: (_, why, error) => {
          setAnswer(undefined);
          if (noAnswer(error)) return failed(why);
          if (!present.current) return failed(why, { word: t("docs.file.do.open"), press: edit });
          edit();
          failed(why);
        },
      },
    );
    setAnswer({ id, text: toast });
  };
  const resolve = (keep: boolean) => {
    const files = new Map<string, number>();
    for (const q of quotes) files.set(q.object, q.version);
    const shown_files = Array.from(files, ([object, version]) => ({ object, version }));
    const text = t(keep ? "docs.pair.left" : "docs.pair.removed");
    const id = enqueue({
      label: text,
      what: text,
      toast: text,
      button: back,
      kind: "",
      about: [],
      body: { proposals: [], links: [] },
      run: async (keepalive) => {
        data(
          await api.POST("/review/items/{id}/resolve", {
            params: { path: { id: item.id } },
            body: { outcome: keep ? "confirmed" : "refuted", shown_files },
            keepalive,
          }),
        );
        await askRowsAgain(client);
      },
      onUndo: () => setAnswer(undefined),
      onIssues: (_, why) => {
        setAnswer(undefined);
        failed(why);
      },
    });
    setAnswer({ id, text });
  };
  if (!quotes.length) return null;
  return (
    <div className="docs-question">
      <strong>{item.source?.object_name}</strong>
      <Link {...recordPath(record.ref)}>{item.label}</Link>
      {quotes.map((q) => (
        <span key={q.position}>
          {t("docs.pair.was", { quote: q.quote })}
          {q.anchor && t("docs.pair.now", { quote: q.anchor })}
          {q.page && (
            <a href={`${attachmentUrl(q.object, q.version)}#page=${q.page}`} target="_blank" rel="noreferrer">
              {t("docs.pair.page", { page: q.page })}
            </a>
          )}
        </span>
      ))}
      {answer ? (
        <div>
          <span role="status">{answer.text}</span>
          {pending && (
            <Button size="sm" variant="outline" onPress={() => undo(pending.id)}>
              {back}
            </Button>
          )}
        </div>
      ) : (
        <div>
          <Button size="sm" variant="outline" onPress={() => resolve(true)}>
            {t("docs.pair.leave")}
          </Button>
          {next.some((s, i) => s !== sources[i]) && (
            <Button size="sm" onPress={correct}>
              {t("docs.pair.correct")}
            </Button>
          )}
          <More deeds={[{ id: "remove", label: t("docs.pair.remove"), run: () => resolve(false) }]} />
        </div>
      )}
    </div>
  );
}
