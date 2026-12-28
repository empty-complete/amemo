// Состояние записи командного набора на её странице (спецификация 2026-12-14-amemo-team-screens-design, раздел 2):
// отклонение агента — полоса о проверке; вопрос — «Открыт» или «Закрыт решением»; заменённая запись — полоса «Заменено
// отклонением» и цепочка замен. Текст у всех видов один, его рисует record/RecordText.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { tw } from "../../api/queries/teamWork";
import type { components } from "../../api/schema";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { NamedText } from "../record/RecordText";
import { recordPath } from "../records/RecordLinks";
import { type TextStyle, textAttributes } from "../text/textStyle";
import { AnswerQuestion } from "./AnswerQuestion";
import "./parts.css";
import { AUTHOR_SLOT, Author, WithAuthor } from "../../ui/Author";

type View = components["schemas"]["RecordView"];

const Ref = ({ r }: { r: { ref: string; label: string } }) => (
  <Link {...recordPath(r.ref)}>{r.label || r.ref}</Link>
);

/** Слова из description под редактором текста: правка их не держит, но видно, что они у записи есть. */
export function AsideText({ name, text, textStyle }: { name: string; text: string; textStyle?: TextStyle }) {
  return (
    <section className="prose" {...textAttributes(textStyle)} aria-label={name}>
      <NamedText name={name} text={text} />
    </section>
  );
}

/** Состояние черновика отклонения и вопроса — над текстом записи. */
export function RecordParts({ view }: { view: View }) {
  const { t } = useTranslation();
  const { kind } = view.payload as unknown as { kind?: string };
  const links = useQuery({ ...q.links(view.ref), enabled: kind === "question" });
  if (kind === "deviation") {
    if (!["draft", "needs_review"].includes(view.status) || view.agent.startsWith("person:")) return null;
    return (
      <p className="tw-band" role="note">
        <Icon name="clock" />
        <span>{t("teamwork.parts.model_draft")}</span>
      </p>
    );
  }
  if (kind === "question") {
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
  const label = pickText((view.payload as unknown as { label?: LangString }).label, lang) || view.ref;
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
