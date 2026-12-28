// В меню связи показываем причину и обе цитаты только из предложения об этой связи.
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Author } from "../../ui/Author";
import { pickText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { atomId, proposalsFor, useLinkHistory } from "./api";
import "./linkreview.css";
import "../record/i18n/load";

type LinkView = components["schemas"]["LinkView"];

export function LinkEvidence({
  recordRef,
  name,
  link,
}: {
  recordRef: string;
  name: string;
  link: LinkView;
}) {
  const { t, i18n } = useTranslation();
  const hist = useLinkHistory(recordRef, true);
  const items = proposalsFor(hist.data?.items ?? [], link, recordRef, link.other.ref);
  const checked = link.review_class === "accepted" || link.review_class === "reviewed";
  const p = checked
    ? items.find((x) => x.link_id === link.id && x.state === "published") ??
      items.find((x) => !x.link_id && x.state === "published")
    : undefined;
  const reason = p?.reason || pickText(link.note, i18n.language);
  const at = link.created_at ?? p?.decided_at;
  const locale = i18n.language.startsWith("en") ? "en-GB" : "ru";
  return (
    <section className="lev" aria-label={t("linkhistory.title", { other: link.other.label })}>
      {reason && <p>{reason.split(/(?<=[.!?…])\s+/u, 1)[0]}</p>}
      {hist.isPending ? (
        <RegionState state="loading" />
      ) : hist.isError ? (
        <RegionState
          state="error"
          message={errorText(hist.error, t("region.offline"))}
          retry={() => hist.refetch()}
        />
      ) : (
        p &&
        (atomId(p.src.ref) === atomId(recordRef) ? [p.src, p.dst] : [p.dst, p.src]).map((end, i) => (
          <figure className="lev__quote" key={end.ref}>
            <figcaption>{i ? link.other.label : name}</figcaption>
            <blockquote>{end.quote}</blockquote>
          </figure>
        ))
      )}
      <p className="muted">
        {link.review_class === "manual" ? (
          <Author agent={link.agent} lang={i18n.language} />
        ) : checked ? (
          t("library.catalyst")
        ) : (
          t("page.unchecked")
        )}
        {at && <> · {new Date(at).toLocaleDateString(locale, { day: "numeric", month: "short" })}</>}
      </p>
    </section>
  );
}
