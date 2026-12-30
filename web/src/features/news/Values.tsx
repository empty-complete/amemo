import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { agentName, dayText, formatValue } from "../../ui/format";
import { conditionOf, type Value } from "../record/Facts";
import { decide } from "./actions";
import { Citation, Document, useDocumentFooter } from "./Document";
import { useGuard } from "./guard";
import { type Action, type Place, type Side, together, values } from "./kinds";
import { Back, Failed, Loading, Word } from "./parts";
import { flat, needs, useVisit } from "./state";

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
            <span className="need-error" role="alert">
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
  const { t } = useTranslation();
  const client = useQueryClient();
  const { visit } = useVisit(from);
  const list = useQuery(needs);
  const row = flat(visit.rows).find((r) => r.key === item) ?? list.data?.items.find((r) => r.key === item);
  const guard = useGuard();
  const [last, setLast] = useState("");
  const [doc, set] = useState<{ place: Place; by: HTMLElement; ref: string }>();
  const inDocument = useDocumentFooter(!!doc);
  const root = useRef<HTMLElement>(null);
  const said = visit.answers[item];
  const heading = row?.key ?? (list.isSuccess ? "answered" : "");
  const undo = !!said && !doc;
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus a new heading, never a background refetch
  useEffect(() => {
    if (root.current?.querySelector(".news-document")) return;
    root.current?.querySelector<HTMLElement>(undo ? "[aria-keyshortcuts]" : "h1")?.focus();
  }, [undo, heading]);
  if (!row || row.kind !== "two_values") {
    if (list.isPending) return <Loading />;
    if (list.isError) return <Failed retry={() => void list.refetch()} />;
    return (
      <section className="news-page" ref={root}>
        <div className="news-pair sheet-head">
          <Back from={from} />
          <h1 tabIndex={-1}>{t("news.answered")}</h1>
        </div>
      </section>
    );
  }
  const { property, sides } = values(row, "two_values");
  const question = property.label || property.code;
  const error = guard.error ? t(guard.error) : "";
  const documentError = inDocument && last === doc?.ref;
  const picked = said?.action;
  const selected = picked === "left" ? sides[0]?.ref : picked === "right" ? sides[1]?.ref : picked;
  const all = t(sides.length === 2 ? "news.both" : "news.all");
  const act = (action: Action) =>
    void guard.run(action, async (signal) => {
      setLast(action === "undo" ? (selected ?? "") : action);
      if (!visit.rows.length) visit.rows = [row];
      await decide(client, visit, row, action, signal);
      if (!signal.aborted) set(undefined);
    });
  const button = (key: string) => {
    const chosen = said && selected === key;
    const label = key === "both" ? all : t("news.right");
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
                keys="Control+Z"
                busy={!!guard.wheel}
                onClick={() => act("undo")}
              />
            )}
          </>
        ) : (
          <Word
            label={label}
            className="news-btn"
            busy={guard.wheel === key}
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
        {error && last === "both" && (
          <span role="alert" className="need-error">
            {error}
          </span>
        )}
        {said && !said.action ? [t("news.answered"), said.who].filter(Boolean).join(" · ") : button("both")}
      </div>
      <div className="news-values" data-two={sides.length === 2 || undefined}>
        {sides.map((side) => (
          <Column
            key={side.ref}
            side={side}
            property={property.code}
            muted={!!said && selected !== side.ref && selected !== "both"}
            error={last === side.ref && !documentError ? error : ""}
            button={button(side.ref)}
            show={(place, by) => set({ place, by, ref: side.ref })}
          />
        ))}
      </div>
      {doc && (
        <Document
          key={doc.ref}
          place={doc.place}
          footer={
            inDocument ? { question, error: documentError ? error : "", actions: button(doc.ref) } : undefined
          }
          close={() => {
            set(undefined);
            doc.by.focus();
          }}
        />
      )}
    </section>
  );
}
