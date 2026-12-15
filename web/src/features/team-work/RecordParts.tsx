// Части записей командного набора на странице записи (спецификация 2026-12-14-amemo-team-screens-design, раздел 2):
// отклонение — «Было», «Не прошло», «Решили», «К чему относится» подписанными частями; решение — «Решение»; вопрос —
// «Открыт» или «Закрыт решением»; заменённая запись — полоса «Заменена отклонением» и цепочка замен.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { agentName, formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { Body, type WikiTarget } from "../record/Body";
import { recordPath } from "../records/RecordList";
import "./team-work.css";

type View = components["schemas"]["RecordView"];
type LinkView = components["schemas"]["LinkView"];
type Payload = { kind?: string; body?: LangString; description?: LangString; label?: LangString };

/** Вид записи, у которого страница показывает свои части вместо сплошного текста. */
export const PARTED = new Set(["deviation", "decision"]);

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="tw-part" aria-label={name}>
      <h2 className="tw-part__name">{name}</h2>
      {children}
    </section>
  );
}

const Ref = ({ r }: { r: { ref: string; label: string } }) => (
  <Link {...recordPath(r.ref)}>{r.label || r.ref}</Link>
);

const toSearch = (label: string): WikiTarget => ({ to: "/search", search: { q: label } });

/** Текст части — тем же Body, что и тело записи: Markdown, [[ссылки]] и формулы работают; пусто — тире. */
function PartText({ text, target }: { text: string; target: (label: string) => WikiTarget }) {
  return text ? <Body text={text} target={target} /> : <p className="tw-part__text">—</p>;
}

/** Части отклонения, решения и состояние вопроса. Без своих частей у вида — ничего. */
export function RecordParts({
  view,
  target = toSearch,
}: {
  view: View;
  target?: (label: string) => WikiTarget;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const p = view.payload as unknown as Payload;
  const links = useQuery({ ...q.links(view.ref), enabled: p.kind === "deviation" || p.kind === "question" });
  if (p.kind === "deviation") {
    const was = (links.data ?? []).filter((l) => l.rel === "supersedes" && l.direction === "out");
    const draft = ["draft", "needs_review"].includes(view.status) && !view.agent.startsWith("person:");
    return (
      <div className="tw-parts">
        {draft && (
          <p className="tw-band" role="note">
            <Icon name="clock" />
            <span>{t("teamwork.parts.model_draft")}</span>
          </p>
        )}
        <Part name={t("teamwork.deviation.was")}>
          <p className="tw-part__text">
            {was.length
              ? was.map((l, i) => (
                  <span key={l.id}>
                    {i > 0 && ", "}
                    <Ref r={l.other} />
                  </span>
                ))
              : "—"}
          </p>
        </Part>
        <Part name={t("teamwork.deviation.failed")}>
          <PartText text={pickText(p.body, lang)} target={target} />
        </Part>
        <Part name={t("teamwork.deviation.decided")}>
          <PartText text={pickText(p.description, lang)} target={target} />
        </Part>
        {!!view.about?.length && (
          <Part name={t("teamwork.deviation.about")}>
            <p className="tw-part__text">
              {view.about.map((a, i) => (
                <span key={a.ref}>
                  {i > 0 && ", "}
                  <Ref r={a} />
                </span>
              ))}
            </p>
          </Part>
        )}
      </div>
    );
  }
  if (p.kind === "decision") {
    const body = pickText(p.body, lang);
    if (!body) return null;
    return (
      <div className="tw-parts">
        <Part name={t("teamwork.parts.decision")}>
          <PartText text={body} target={target} />
        </Part>
      </div>
    );
  }
  if (p.kind === "question") {
    const answer = (links.data ?? []).find(
      (l) => l.rel === "answers" && l.direction === "in" && (!l.other.kind || l.other.kind === "decision"),
    );
    if (links.isPending) return null;
    return (
      <p className="tw-parts">
        <span className="tw-state" data-state={answer ? "closed" : "open"}>
          <Icon name={answer ? "check" : "help"} />
          {answer ? (
            <span>
              {t("teamwork.parts.closed")} <Ref r={answer.other} />
            </span>
          ) : (
            t("teamwork.parts.open")
          )}
        </span>
      </p>
    );
  }
  return null;
}

/** Полоса над заменённой записью: «Заменена отклонением: название». */
export function SupersededBar({ view }: { view: View }) {
  const { t } = useTranslation();
  const links = useQuery({ ...q.links(view.ref), enabled: view.status === "superseded" });
  if (view.status !== "superseded" || links.isPending) return null;
  const by = (links.data ?? []).find((l) => l.rel === "supersedes" && l.direction === "in");
  return (
    <p className="tw-band tw-band--warn" role="note">
      <Icon name="archive" />
      <span>
        {by ? (
          <>
            {by.other.kind === "deviation"
              ? t("teamwork.parts.superseded_by")
              : t("teamwork.parts.superseded")}{" "}
            <Ref r={by.other} />
          </>
        ) : (
          t("teamwork.parts.superseded")
        )}
      </span>
    </p>
  );
}

type Step = { ref: string; label: string; agent?: string; at?: string };

/** Цепочка замен по связям supersedes: от самой ранней записи к последней, до шести шагов в каждую сторону. */
export function ReplacementChain({ view }: { view: View }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const label = pickText((view.payload as unknown as Payload).label, lang) || view.ref;
  const chain = useQuery({
    queryKey: ["replacement-chain", view.ref],
    queryFn: async () => {
      const links = (ref: string) => qc.fetchQuery(q.links(ref)) as Promise<LinkView[]>;
      const pick = (list: LinkView[], direction: "in" | "out") =>
        list.find((l) => l.rel === "supersedes" && l.direction === direction);
      const before: Step[] = [];
      const after: Step[] = [];
      const seen = new Set([view.ref]);
      // назад: что заменила эта запись
      let ref = view.ref;
      for (let i = 0; i < 6; i++) {
        const l = pick(await links(ref), "out");
        if (!l || seen.has(l.other.ref)) break;
        seen.add(l.other.ref);
        before.unshift({ ref: l.other.ref, label: l.other.label, agent: l.agent, at: l.created_at });
        ref = l.other.ref;
      }
      // вперёд: чем заменена
      ref = view.ref;
      for (let i = 0; i < 6; i++) {
        const l = pick(await links(ref), "in");
        if (!l || seen.has(l.other.ref)) break;
        seen.add(l.other.ref);
        after.push({ ref: l.other.ref, label: l.other.label, agent: l.agent, at: l.created_at });
        ref = l.other.ref;
      }
      return { before, after };
    },
  });
  const steps = chain.data;
  if (!steps || (!steps.before.length && !steps.after.length)) return null;
  const line = (s: Step) =>
    s.agent && s.at
      ? t("teamwork.parts.chain_line", { who: agentName(s.agent, lang), when: formatDate(s.at, lang, true) })
      : null;
  return (
    <section className="widget" aria-labelledby="tw-chain-title">
      <h2 id="tw-chain-title">{t("teamwork.parts.chain")}</h2>
      <ol className="tw-chain">
        {steps.before.map((s) => (
          <li key={s.ref}>
            <Icon name="archive" />
            <span>
              <Ref r={s} />
              {line(s) && <span className="tw-chain__meta">{line(s)}</span>}
            </span>
          </li>
        ))}
        <li aria-current="true">
          <Icon name={view.status === "superseded" ? "archive" : "fork"} />
          <span>
            {label} <span className="muted">({t("teamwork.parts.this")})</span>
          </span>
        </li>
        {steps.after.map((s) => (
          <li key={s.ref}>
            <Icon name="fork" />
            <span>
              <Ref r={s} />
              {line(s) && <span className="tw-chain__meta">{line(s)}</span>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
