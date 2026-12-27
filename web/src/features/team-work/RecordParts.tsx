// Части записей командного набора на странице записи (спецификация 2026-12-14-amemo-team-screens-design, раздел 2):
// отклонение — «Было», «Не прошло», «Решили», «К чему относится» подписанными частями; решение — «Решение» и «Действует с»; вопрос —
// «Открыт» или «Закрыт решением»; заменённая запись — полоса «Заменено отклонением» и цепочка замен.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { tw } from "../../api/queries/teamWork";
import type { components } from "../../api/schema";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { type TextField, textOf } from "../../ui/textOf";
import type { selectionRange } from "../chat/context";
import { Body, type WikiTarget } from "../record/Body";
import { recordPath } from "../records/RecordList";
import { AnswerQuestion } from "./AnswerQuestion";
import "./parts.css";
import { AUTHOR_SLOT, Author, WithAuthor } from "../../ui/Author";

type View = components["schemas"]["RecordView"];
/** Выделение в тексте записи; field — часть, показанная своим полем: место в ней и есть место в поле. */
export type OnTextSelection = (
  range: ReturnType<typeof selectionRange>,
  ambiguous: string,
  field?: TextField,
) => void;
type Payload = {
  kind?: string;
  body?: LangString;
  description?: LangString;
  label?: LangString;
  valid_from?: string;
  valid_to?: string;
};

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
function PartText({ text, target, onSelection }: ComponentProps<typeof Body>) {
  return text ? (
    <Body text={text} target={target} onSelection={onSelection} />
  ) : (
    <p className="tw-part__text">—</p>
  );
}

/** Два текста отклонения, «Не прошло» и «Решили», под своими названиями — внутри tw-parts, где бы его ни читали. */
export function DeviationText({
  payload,
  target = toSearch,
  onSelection,
}: {
  payload: unknown;
  onSelection?: OnTextSelection;
  target?: (label: string) => WikiTarget;
}) {
  const { t, i18n } = useTranslation();
  const p = payload as Payload;
  const part = (field: TextField, name: string) => (
    <Part name={name}>
      <PartText
        text={pickText(p[field], i18n.language)}
        target={target}
        onSelection={onSelection && ((range, ambiguous) => onSelection(range, ambiguous, field))}
      />
    </Part>
  );
  return (
    <>
      {part("body", t("teamwork.deviation.failed"))}
      {part("description", t("teamwork.deviation.decided"))}
    </>
  );
}

/** Слова из description под редактором текста: правка их не держит, но видно, что они у записи есть. */
export function AsideText({ name, text }: { name: string; text: string }) {
  return (
    <Part name={name}>
      <Body text={text} target={toSearch} />
    </Part>
  );
}

/** Части отклонения, решения и состояние вопроса. Без своих частей у вида — ничего. */
export function RecordParts({
  view,
  target = toSearch,
  onSelection,
}: {
  view: View;
  onSelection?: OnTextSelection;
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
        <DeviationText payload={p} target={target} onSelection={onSelection} />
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
    const body = textOf(p, lang);
    // with an end date the Properties row shows the whole range, so the start is not shown twice
    const since = p.valid_to ? undefined : p.valid_from;
    if (!body && !since) return null;
    return (
      <div className="tw-parts">
        {body && (
          <Part name={t("teamwork.parts.decision")}>
            <PartText text={body} target={target} onSelection={onSelection} />
          </Part>
        )}
        {since && (
          <Part name={t("teamwork.parts.valid_from")}>
            <p className="tw-part__text">
              <time dateTime={since}>{formatDate(since, lang)}</time>
            </p>
          </Part>
        )}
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
        {!answer && <AnswerQuestion view={view} />}
      </p>
    );
  }
  return null;
}

/** Полоса над заменённой записью: «Заменено отклонением: название». */
export function SupersededBar({ view }: { view: View }) {
  const { t } = useTranslation();
  const links = useQuery({ ...q.links(view.ref), enabled: view.status === "superseded" });
  // a merged record: the merge bar above already says where it went
  if (view.status !== "superseded" || view.merge?.into || links.isPending) return null;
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
  const label = pickText((view.payload as unknown as Payload).label, lang) || view.ref;
  const chain = useQuery(tw.replacements(view.ref));
  const steps = chain.data;
  if (!steps || (!steps.before.length && !steps.after.length)) return null;
  const line = (s: Step) =>
    s.agent && s.at ? (
      <WithAuthor
        text={t("teamwork.parts.chain_line", { who: AUTHOR_SLOT, when: formatDate(s.at, lang, true) })}
        author={<Author agent={s.agent} lang={lang} />}
      />
    ) : null;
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
