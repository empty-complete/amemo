import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { agentName, dayText, formatValue } from "../../ui/format";
import { conditionOf, type Value } from "../record/Facts";
import { decide } from "./actions";
import { Citation, Document } from "./Document";
import { useGuard } from "./guard";
import { type Action, describeNeed, type Place, type Side, together, values } from "./kinds";
import { Back, Failed, Loading, ReloadQuestion, Word } from "./parts";
import { activeSheet, useReading } from "./reading";
import { flat, mark, useQuestions, useVisit } from "./state";

function Column({
  side,
  property,
  muted,
  error,
  button,
  show,
}: {
  side: Side;
  property: string;
  muted: boolean;
  error: string;
  button: ReactNode;
  show: (place: Place, button: HTMLElement) => void;
}) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const { data } = useQuery(q.record(side.ref));
  const source = data?.sources[0];
  const content = (data?.payload as { content?: { values?: Value[] } } | undefined)?.content;
  const v = content?.values?.find((x) => x.property === property);
  const condition = v && conditionOf(v, lang);
  const name = source?.object_name || source?.identifier || source?.quote;
  const author = agentName(data?.agent, lang, data?.person);
  const by = [author, dayText(side.at, lang)].filter(Boolean).join(" · ");
  return (
    <section className="news-value" data-muted={muted || undefined}>
      <strong>{together(formatValue(side.value, lang))}</strong>
      {condition && <span>{condition}</span>}
      {(side.place || name) && (
        <div className="news-source">{side.place ? <Citation place={side.place} onOpen={show} /> : name}</div>
      )}
      {(error || by) && (
        <span className="news-why">
          {error && (
            <span className="need-error" role="alert" tabIndex={-1}>
              {error}
            </span>
          )}
          {error && by ? `· ${by}` : by}
        </span>
      )}
      {button}
    </section>
  );
}

export function Values({ item, from }: { item: string; from?: string }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const { visit } = useVisit(from);
  const { list, gone } = useQuestions(visit);
  const [pressed, setAttempt] = useState(item);
  const attempt = mark(pressed) === mark(item) ? pressed : item;
  const saved = flat(visit.rows).find((r) => r.key === attempt);
  const current = list.data?.items.find((r) => !r.late && mark(r.key) === mark(item));
  const row = visit.answers[attempt] || visit.holding.has(attempt) || !list.data ? saved : current;
  const guard = useGuard();
  const [last, setLast] = useState("");
  const root = useRef<HTMLElement>(null);
  const retry = !!row && list.isError && visit.checking.has(row.key);
  const reading = useReading(row, visit, root, retry);
  const { doc, inDocument, revised } = reading;
  const said = row && visit.answers[row.key];
  const missing = [gone, ...visit.checking.keys()].some((key) => key && mark(key) === mark(item));
  const heading = row ? mark(row.key) : list.isSuccess ? "answered" : "";
  const result = doc ? undefined : said;
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus a new heading, never a background refetch
  useEffect(() => {
    const sheet = root.current;
    if (!sheet || sheet.querySelector(".news-document") || !activeSheet(sheet)) return;
    if (result && document.activeElement?.closest(".news-cite")) return;
    sheet.querySelector<HTMLElement>(result?.undo ? "[aria-keyshortcuts]" : "h1")?.focus();
  }, [result, heading]);
  if (!row || row.kind !== "two_values") {
    if (list.isPending) return <Loading />;
    if (list.isError) return <Failed retry={() => void list.refetch()} />;
    return (
      <section className="news-page" ref={root}>
        <div className="news-pair sheet-head">
          <Back from={from} />
          <h1 tabIndex={-1}>{t(missing ? "news.questionGone" : "news.answered")}</h1>
        </div>
      </section>
    );
  }
  const { property, sides } = values(row, "two_values");
  const question = property.label || property.code;
  const error =
    (retry && t("news.refreshFailed")) ||
    (revised && t(revised)) ||
    (guard.error && !visit.checking.has(row.key) && t(guard.error)) ||
    "";
  const notice = !!revised || retry;
  const documentError = inDocument && (notice || last === doc?.ref);
  const picked = said?.action;
  const selected = picked === "left" ? sides[0]?.ref : picked === "right" ? sides[1]?.ref : picked;
  const all = t(sides.length === 2 ? "news.both" : "news.all");
  const act = (action: Action) =>
    void guard.run(action, async (signal) => {
      reading.reviewed();
      setLast(action === "undo" ? (selected ?? "") : action);
      setAttempt(row.key);
      if (action !== "undo") {
        const old = visit.rows.find((r) => !visit.answers[r.key] && mark(r.key) === mark(row.key));
        visit.rows = old ? visit.rows.map((r) => (r === old ? row : r)) : [...visit.rows, row];
      }
      await decide(client, visit, row, action, signal);
      if (!signal.aborted) reading.clear();
    });
  const button = (key: string, footer = false) => {
    const chosen = said && selected === key;
    const side = footer && revised && sides.find((s) => s.ref === key);
    const label = side ? formatValue(side.value, i18n.language) : key === "both" ? all : t("news.right");
    return (
      <div
        className={chosen ? "need-actions shows" : "need-actions"}
        data-hidden={(!!said && !chosen) || undefined}
      >
        {chosen && said ? (
          <>
            {key === "both" ? all : t("news.chosenOne")}
            {said.who && " · " + said.who}
            {said.undo && (
              <Word
                label={t("news.undo")}
                keys={footer ? undefined : "Control+Z"}
                busy={!!guard.wheel}
                onClick={() => act("undo")}
              />
            )}
          </>
        ) : (
          <Word
            label={label}
            className="news-btn"
            busy={!revised && guard.wheel === key}
            onClick={() => act(key as Action)}
          />
        )}
      </div>
    );
  };
  return (
    <section className="news-page" ref={root}>
      <div className="news-pair sheet-head">
        <Back from={from} />
        <h1 tabIndex={-1}>{question}</h1>
        {error && !notice && last === "both" && (
          <span role="alert" className="need-error" tabIndex={-1}>
            {error}
          </span>
        )}
        {!retry &&
          (said && !said.action
            ? [t("news.answered"), said.who].filter(Boolean).join(" · ")
            : button("both"))}
      </div>
      {notice && !inDocument && (
        <div className="need-error" role="alert" tabIndex={-1}>
          {error}
        </div>
      )}
      {retry && <ReloadQuestion />}
      <div className="news-values" data-two={sides.length === 2 || undefined}>
        {sides.map((side) => (
          <Column
            key={side.ref}
            side={side}
            property={property.code}
            muted={!!said && selected !== side.ref && selected !== "both"}
            error={last === side.ref && !notice && !documentError ? error : ""}
            button={!retry && button(side.ref)}
            show={(place, by) => reading.open(place, by, side.ref)}
          />
        ))}
      </div>
      {doc && (
        <Document
          key={doc.id}
          place={doc.place}
          footer={
            inDocument
              ? {
                  question: revised ? describeNeed(row, t, i18n.language).question : question,
                  error: documentError ? error : "",
                  actions: retry ? <ReloadQuestion /> : button(doc.ref, true),
                }
              : undefined
          }
          close={reading.close}
        />
      )}
    </section>
  );
}
