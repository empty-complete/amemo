// What leaves for the server, a row for a record as the publish preview built it (amemo.outgoing). Under the name stand
// only the things the page of the record does not say: why it may not leave, new tags, files with their addresses,
// links with their note and qualifiers, personal records the text names. The person sends the digest of this list and
// nothing else.
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Sign } from "../../ui/InfoTip";
import { type LangString, pickText } from "../../ui/lang";
import { readable } from "../review/diff";

type Out = components["schemas"]["OutgoingRecord"];
type OutFile = Out["files"][number];

/** A stored file is named by its type («PDF»). */
function fileWord(f: OutFile): string {
  if (f.kind !== "file") return "";
  const ext = /\.([a-z0-9]{2,5})$/i.exec(f.name ?? "")?.[1];
  return (ext ?? (f.media_type === "application/pdf" ? "pdf" : "")).toUpperCase();
}

/** A page has its name and address together, even in the preview of a version. */
export function OutgoingFile({ f, className }: { f: OutFile; className: string }) {
  const { t, i18n } = useTranslation();
  if (f.kind === "web") {
    if (!f.name || f.name === f.url) return <span className={className}>{f.url || f.object}</span>;
    return (
      <>
        {f.name}
        {f.url && <span className={className}> · {f.url}</span>}
      </>
    );
  }
  const date = f.retrieved_at ? new Date(f.retrieved_at) : null;
  const parts = [
    f.kind === "file" && /\.pdf$/i.test(f.name ?? "")
      ? ""
      : fileWord(f) || t(`review.file_kind.${f.kind}`, { defaultValue: f.kind }),
    date && !Number.isNaN(date.getTime())
      ? `${t("review.part.retrieved_at")}: ${date.toLocaleDateString(i18n.language)}`
      : "",
  ].filter(Boolean);
  return (
    <>
      {f.name || f.object}
      {parts.length > 0 && <span className={className}> · {parts.join(" · ")}</span>}
      {f.url && <div className={className}>{f.url}</div>}
    </>
  );
}

/** A file with a tick of its own (PublishFiles) has only that row. */
export const ticked = (f: OutFile) => !!f.digests?.length;

/** The files that leave without a question: pages, letters and, on an older server, every file. */
export function OutgoingFiles({ files, ticks }: { files: OutFile[]; ticks: boolean }) {
  const { t } = useTranslation();
  const leaving = files.filter((f) => f.send !== false && !(ticks && ticked(f)));
  if (!leaving.length) return null;
  return (
    <div className="teamout__list">
      <span className="teamdlg__note">{t("team.publish.out.files")}</span>
      <ul>
        {leaving.map((f) => (
          <li key={f.object}>
            <OutgoingFile f={f} className="teamout__url" />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function OutgoingRefusal({ reasons }: { reasons: Out["refused"] }) {
  const { t } = useTranslation();
  if (!reasons.length) return null;
  return (
    <p className="crymerge__warn">
      <Sign tone="warning" />
      <span>{reasons.map((r) => t(`team.publish.out.refused.${r}`)).join(" ")}</span>
    </p>
  );
}

export function Outgoing({
  items,
  records,
  ticks,
}: {
  items: Out[];
  records: { ref: string; label: string }[];
  /** The files have ticks of their own under the list. */
  ticks: boolean;
}) {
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
            {o.new_tags.length > 0 && (
              <p className="teamdlg__note">
                {t("team.publish.out.new_tags", { tags: o.new_tags.map((x) => `#${x}`).join(", ") })}
              </p>
            )}
            <OutgoingFiles files={o.files} ticks={ticks} />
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
              <p className="teamdlg__note">
                {t("team.publish.out.mentions", { names: o.mentions.map((m) => m.label).join(", ") })}
                {more > 0 && ` ${t("team.publish.out.mentions_more", { count: more })}`}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
