// «Почему эта связь»: по желанию раскрываемая история связи в карточке записи. Видно, установлена ли связь
// (человеком или после независимой проверки) или её статус неизвестен, точные цитаты обеих версий, основание,
// кто предложил и кто проверил — в той мере, в какой служба это читателю отдаёт. Обязательной очереди нет.
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Unfold } from "../../ui/Fold";
import { formatDate } from "../../ui/format";
import { RegionState } from "../../ui/RegionState";
import { atomId, type Proposal, type ProposalEnd, proposalsFor, useLinkHistory } from "./api";
import "./linkreview.css";
import { AUTHOR_SLOT, Author, WithAuthor } from "../../ui/Author";

type LinkView = components["schemas"]["LinkView"];

function Quote({ who, end }: { who: string; end: ProposalEnd }) {
  const { t } = useTranslation();
  return (
    <figure className="lev__quote">
      <figcaption>
        {who} · {t("linkhistory.version", { n: end.revision })}
      </figcaption>
      <blockquote>{end.quote}</blockquote>
    </figure>
  );
}

function Model({ model, source }: { model?: string | null; source?: string | null }) {
  const { t } = useTranslation();
  if (!model) return <span className="muted">{t("linkhistory.model_hidden")}</span>;
  return (
    <span>
      <code>{model}</code>{" "}
      <small className="muted">
        ({t(`maintenance.model_source.${source ?? "unknown"}`, { defaultValue: source ?? "" })})
      </small>
    </span>
  );
}

function ProposalCard({ p, self }: { p: Proposal; self: string }) {
  const { t, i18n } = useTranslation();
  const mineIsSrc = atomId(p.src.ref) === atomId(self);
  const [mine, theirs] = mineIsSrc ? [p.src, p.dst] : [p.dst, p.src];
  // снята не владельцем (запись облачного кристалла, пустая причина): «не установлена», а не «убрана владельцем»
  const notMade = p.state === "withdrawn" && !!p.pending_reason && p.pending_reason !== "owner_withdrawn";
  return (
    <li className="lev__item" data-state={p.state}>
      <p className="lev__head">
        <span className="lev__state">
          {t(`linkhistory.state.${notMade ? "not_made" : p.state}`, { defaultValue: p.state })}
        </span>
        {p.pending_reason && p.state !== "published" && (
          <span className="muted">
            {" · "}
            {t(`maintenance.reason.${p.pending_reason.split(":", 1)[0]}`, {
              defaultValue: t(`linkhistory.pending.${p.pending_reason}`, { defaultValue: p.pending_reason }),
            })}
          </span>
        )}
      </p>
      {p.reason && (
        <p className="lev__reason">
          <span className="muted">{t("linkhistory.reason")}: </span>
          {p.reason}
        </p>
      )}
      <Quote who={t("linkhistory.this_note")} end={mine} />
      <Quote who={t("linkhistory.other_note")} end={theirs} />
      <dl className="lev__who">
        <dt>{t("linkhistory.proposed_by")}</dt>
        <dd>
          <Model model={p.proposer_model} source={p.proposer_model_source} />{" "}
          <time className="muted" dateTime={p.created_at}>
            {formatDate(p.created_at, i18n.language, true)}
          </time>
        </dd>
        {p.reviews.length === 0 ? (
          <>
            <dt>{t("linkhistory.reviewed_by")}</dt>
            <dd className="muted">{t("linkhistory.no_review")}</dd>
          </>
        ) : (
          p.reviews.map((r) => (
            <div key={`${r.created_at}-${r.verdict}`} className="lev__review">
              <dt>{t("linkhistory.reviewed_by")}</dt>
              <dd>
                <Model model={r.reviewer_model} source={r.reviewer_model_source} />{" "}
                <span className="lev__verdict" data-verdict={r.verdict}>
                  {t(`linkhistory.verdict.${r.verdict}`, { defaultValue: r.verdict })}
                </span>
                {r.void_reason && (
                  <span className="muted">
                    {" · "}
                    {t(`maintenance.reason.${r.void_reason.split(":", 1)[0]}`, {
                      defaultValue: r.void_reason,
                    })}
                  </span>
                )}
                {r.reason && <span className="lev__rreason">{r.reason}</span>}
              </dd>
            </div>
          ))
        )}
      </dl>
      {p.rules_version && (
        <p className="muted lev__rules">{t("linkhistory.rules", { v: p.rules_version })}</p>
      )}
    </li>
  );
}

/** Строка состояния связи: сделана человеком, проверена другой моделью, проверена Хранителем той же моделью или статус неизвестен. */
export function EstablishedLine({ link }: { link: LinkView }) {
  const { t, i18n } = useTranslation();
  const cls = link.review_class ?? "unknown";
  return (
    <p className="lev__est" data-class={cls}>
      {cls === "manual" ? (
        <WithAuthor
          text={t("linkhistory.class.manual", { who: AUTHOR_SLOT })}
          author={<Author agent={link.agent} lang={i18n.language} />}
        />
      ) : (
        t(`linkhistory.class.${cls}`)
      )}
    </p>
  );
}

export function LinkEvidence({
  recordRef,
  link,
  children,
}: {
  recordRef: string;
  link: LinkView;
  /** действия владельца (убрать связь) — их добавляет вызывающий */
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const panel = useId();
  const hist = useLinkHistory(recordRef, open);
  const mine = hist.data ? proposalsFor(hist.data.items, link, recordRef, link.other.ref) : [];
  return (
    <>
      <button
        type="button"
        className="lev__toggle"
        aria-expanded={open}
        aria-controls={panel}
        aria-label={t("linkhistory.why_for", { other: link.other.label })}
        onClick={() => setOpen((o) => !o)}
      >
        {t("linkhistory.why")}
      </button>
      <Unfold open={open}>
        <section id={panel} className="lev" aria-label={t("linkhistory.title", { other: link.other.label })}>
          <EstablishedLine link={link} />
          {hist.isPending ? (
            <RegionState state="loading" />
          ) : hist.isError ? (
            <RegionState
              state="error"
              message={errorText(hist.error, t("region.offline"))}
              retry={() => hist.refetch()}
            />
          ) : mine.length === 0 ? (
            <p className="muted">
              {t(link.review_class === "manual" ? "linkhistory.none_manual" : "linkhistory.none")}
            </p>
          ) : (
            <ol className="lev__list">
              {mine.map((p) => (
                <ProposalCard key={p.proposal_id} p={p} self={recordRef} />
              ))}
            </ol>
          )}
          {children}
        </section>
      </Unfold>
    </>
  );
}
