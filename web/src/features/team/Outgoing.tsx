// What leaves for the server, record by record, exactly as the publish preview built it (amemo.outgoing): the text,
// fields that stay home, why a record may not leave, new tags, files with their addresses, links with their note and
// qualifiers, personal records the text names. The person sends the digest of this list and nothing else.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { Fold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { kindLabel } from "../records/RecordLinks";
import { readable } from "../review/diff";

type Out = components["schemas"]["OutgoingRecord"];
/** Fields a person reads first; the rest follow in the order the service sent them. */
const FIRST = ["label", "summary_plain", "body", "description", "text", "tags"];

type OutFile = Out["files"][number];

/** A stored file is named by its type («PDF»); a page and a message by their kind in plain words. */
function fileWord(f: OutFile): string {
  if (f.kind !== "file") return "";
  const ext = /\.([a-z0-9]{2,5})$/i.exec(f.name ?? "")?.[1];
  return (ext ?? (f.media_type === "application/pdf" ? "pdf" : "")).toUpperCase();
}

/** A file as it leaves: its name, kind or type, date of retrieval and address, in plain words. */
export function OutgoingFile({ f, className }: { f: OutFile; className: string }) {
  const { t, i18n } = useTranslation();
  const date = f.retrieved_at ? new Date(f.retrieved_at) : null;
  const parts = [
    fileWord(f) || t(`review.file_kind.${f.kind}`, { defaultValue: f.kind }),
    date && !Number.isNaN(date.getTime())
      ? `${t("review.part.retrieved_at")}: ${date.toLocaleDateString(i18n.language)}`
      : "",
  ].filter(Boolean);
  return (
    <>
      {f.name || f.object}
      <span className={className}> · {parts.join(" · ")}</span>
      {f.url && <span className={className}> · {f.url}</span>}
    </>
  );
}

export function OutgoingFields({ body }: { body: Record<string, unknown> }) {
  const { t, i18n } = useTranslation();
  const vocab = useQuery({ ...q.vocab("kind"), enabled: typeof body.kind === "string" });
  // coded values in the words the app has: the kind from the vocabulary, the basis from the record words
  const shown = (k: string): string => {
    const v = body[k];
    if (k === "kind" && typeof v === "string") return kindLabel(vocab.data, v, i18n.language);
    if (k === "basis" && typeof v === "string") return t(`record.basis.${v}`, { defaultValue: v });
    return readable(v);
  };
  const keys = Object.keys(body)
    // the person's own word is no ground to name: the record is theirs
    .filter((k) => body[k] != null && body[k] !== "" && !(k === "basis" && body[k] === "author"))
    .sort((a, b) => (FIRST.indexOf(a) + 1 || 99) - (FIRST.indexOf(b) + 1 || 99));
  return (
    <dl className="teamout__fields">
      {keys.map((k) => (
        <div key={k}>
          <dt>{t(`review.field.${k}`, { defaultValue: k })}</dt>
          <dd>{shown(k)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function OutgoingRefusal({ reasons }: { reasons: Out["refused"] }) {
  const { t } = useTranslation();
  if (!reasons.length) return null;
  return (
    <p className="crymerge__warn">
      <Icon name="warn" />
      <span>{reasons.map((r) => t(`team.publish.out.refused.${r}`)).join(" ")}</span>
    </p>
  );
}

export function Outgoing({ items, records }: { items: Out[]; records: { ref: string; label: string }[] }) {
  const { t, i18n } = useTranslation();
  if (!items.length) return null;
  const names = new Map(records.map((r) => [r.ref, r.label]));
  return (
    <ul className="teamout" aria-label={t("team.publish.out.title")}>
      {items.map((o) => {
        const body = (o.body ?? {}) as Record<string, unknown>;
        const label =
          pickText(body.label as LangString | undefined, i18n.language) || names.get(o.record) || o.record;
        const more = o.mentions_total - o.mentions.length;
        return (
          <li key={o.record} className="teamout__item" data-refused={o.refused.length > 0 || undefined}>
            <span className="teamout__name">{label}</span>
            <OutgoingRefusal reasons={o.refused} />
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
            {o.files.some((f) => f.send !== false) && (
              <div className="teamout__list">
                <span className="teamdlg__note">{t("team.publish.out.files")}</span>
                <ul>
                  {/* a file whose bytes stay home is not «уйдёт»: its tick «Отправить» stands below */}
                  {o.files
                    .filter((f) => f.send !== false)
                    .map((f) => (
                      <li key={f.object}>
                        <OutgoingFile f={f} className="teamout__url" />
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
                      {l.confidence != null && (
                        <span className="teamout__url">
                          {" "}
                          · {t("review.part.confidence")}: {l.confidence}
                        </span>
                      )}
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

/** The fields that stay home, in words: the import and origin details are one phrase, the own folder one word, other
 *  paths by their last name. */
function removedWords(paths: string[], t: (k: string) => string): string {
  const origin = paths.some((p) => p.startsWith("provenance."));
  const word = (p: string) => (p === "folder" ? t("team.publish.out.folder") : (p.split(".").pop() ?? p));
  const rest = paths.filter((p) => !p.startsWith("provenance.")).map(word);
  return [...(origin ? [t("team.publish.out.origin")] : []), ...rest].join(", ");
}
