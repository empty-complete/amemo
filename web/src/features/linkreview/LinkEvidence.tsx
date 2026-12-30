// В меню связи показываем причину и обе цитаты только из предложения об этой связи.
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Author } from "../../ui/Author";
import { Fold } from "../../ui/Fold";
import { dayText } from "../../ui/format";
import { pickText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { atomId, proposalsFor, useLinkHistory } from "./api";
import "./linkreview.css";
import "../record/i18n/load";

type LinkView = components["schemas"]["LinkView"];

function Reason({ text }: { text: string }) {
  // После сокращения («см. рис. А») предложение продолжается.
  const at = text.search(/(?<=\p{L}{4}[.!?…])\s+(?=[«“"(]?\p{Lu})/u);
  if (at < 0) return <p>{text}</p>;
  return (
    <Fold className="lev__reason" summary={text.slice(0, at)}>
      <p>{text.slice(at).trimStart()}</p>
    </Fold>
  );
}

export function LinkEvidence({ recordRef, name, link }: { recordRef: string; name: string; link: LinkView }) {
  const { t, i18n } = useTranslation();
  const hist = useLinkHistory(recordRef, true);
  const items = proposalsFor(hist.data?.items ?? [], link, recordRef, link.other.ref);
  const checked = link.review_class === "accepted" || link.review_class === "reviewed";
  const p = checked
    ? (items.find((x) => x.link_id === link.id && x.state === "published") ??
      items.find((x) => !x.link_id && x.state === "published"))
    : undefined;
  const reason = p?.reason || pickText(link.note, i18n.language);
  const at = link.created_at ?? p?.decided_at;
  return (
    <section className="lev" aria-label={t("linkhistory.title", { other: link.other.label })}>
      {reason && <Reason text={reason} />}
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
        {at && <> · {dayText(at, i18n.language, { month: "short" })}</>}
      </p>
    </section>
  );
}
