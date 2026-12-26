// What leaves for the server, record by record, exactly as the publish preview built it (amemo.outgoing): the text,
// fields that stay home, why a record may not leave, new tags, files with their addresses, links with their note and
// qualifiers, personal records the text names. The person sends the digest of this list and nothing else.
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Fold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { readable } from "../review/diff";

type Out = components["schemas"]["OutgoingRecord"];
/** Fields a person reads first; the rest follow in the order the service sent them. */
const FIRST = ["label", "summary_plain", "body", "text", "tags"];

export function OutgoingFields({ body }: { body: Record<string, unknown> }) {
  const { t } = useTranslation();
  const keys = Object.keys(body)
    .filter((k) => body[k] != null && body[k] !== "")
    .sort((a, b) => (FIRST.indexOf(a) + 1 || 99) - (FIRST.indexOf(b) + 1 || 99));
  return (
    <dl className="teamout__fields">
      {keys.map((k) => (
        <div key={k}>
          <dt>{t(`review.field.${k}`, { defaultValue: k })}</dt>
          <dd>{readable(body[k])}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Outgoing({ items }: { items: Out[] }) {
  const { t, i18n } = useTranslation();
  return (
    <ul className="teamout" aria-label={t("team.publish.out.title")}>
      {items.map((o) => {
        const body = (o.body ?? {}) as Record<string, unknown>;
        const label = pickText(body.label as LangString | undefined, i18n.language) || o.record;
        const more = o.mentions_total - o.mentions.length;
        return (
          <li key={o.record} className="teamout__item" data-refused={o.refused.length > 0 || undefined}>
            <span className="teamout__name">{label}</span>
            {o.refused.length > 0 && (
              <p className="crymerge__warn">
                <Icon name="warn" />
                <span>{o.refused.map((r) => t(`team.publish.out.refused.${r}`)).join(" ")}</span>
              </p>
            )}
            <Fold summary={t("team.publish.out.text")} className="teamout__fold">
              <OutgoingFields body={body} />
            </Fold>
            {o.removed.length > 0 && (
              <p className="teamdlg__note">
                {t("team.publish.out.removed", { fields: removedWords(o.removed, t) })}
              </p>
            )}
            {o.new_tags.length > 0 && (
              <p className="teamdlg__note">
                {t("team.publish.out.new_tags", { tags: o.new_tags.map((x) => `#${x}`).join(", ") })}
              </p>
            )}
            {o.files.length > 0 && (
              <div className="teamout__list">
                <span className="teamdlg__note">{t("team.publish.out.files")}</span>
                <ul>
                  {o.files.map((f) => (
                    <li key={f.object}>
                      {f.name || f.object}
                      {f.url && <span className="teamout__url"> · {f.url}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {o.links.length > 0 && (
              <div className="teamout__list">
                <span className="teamdlg__note">{t("team.publish.out.links")}</span>
                <ul>
                  {o.links.map((l) => (
                    <li key={`${l.rel}:${l.target}`}>
                      {t(`record.rel.${l.rel}`, { defaultValue: l.rel })} → {l.label || l.target}
                      {l.note && <span className="teamout__url"> · {l.note}</span>}
                      {l.qualifiers && Object.keys(l.qualifiers).length > 0 && (
                        <span className="teamout__url"> · {readable(l.qualifiers).replace(/\n/g, "; ")}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {o.mentions_total > 0 && (
              <p className="crymerge__warn">
                <Icon name="warn" />
                <span>
                  {t("team.publish.out.mentions", { names: o.mentions.map((m) => m.label).join(", ") })}
                  {more > 0 && ` ${t("team.publish.out.mentions_more", { count: more })}`}
                </span>
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The fields that stay home, in words: the import and origin details are one phrase, other paths by their last name. */
function removedWords(paths: string[], t: (k: string) => string): string {
  const origin = paths.some((p) => p.startsWith("provenance."));
  const rest = paths.filter((p) => !p.startsWith("provenance.")).map((p) => p.split(".").pop() ?? p);
  return [...(origin ? [t("team.publish.out.origin")] : []), ...rest].join(", ");
}
