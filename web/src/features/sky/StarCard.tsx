import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { KindChip } from "../../ui/KindChip";
import { type LangString, pickText } from "../../ui/lang";
import { kindLabel, recordPath } from "../records/RecordList";
import type { Sky, Star } from "./model";
import { RoleBlock } from "./RoleBlock";
import type { AuthorScope } from "./roles";

/** Selection preview shared by the map and the record neighbourhood. */
export function StarCard({
  star,
  sky,
  onFollow,
  onAround,
  floating = false,
  authorScope = "all",
}: {
  star: Star;
  sky: Sky;
  onFollow: (id: string) => void;
  onAround?: (id: string) => void;
  floating?: boolean;
  /** Author scope of the map (All / Mine / AI): the role is counted in it. */
  authorScope?: AuthorScope;
}) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  // временная звезда (@new-…) ещё не записана — читать нечего
  const rec = useQuery({ ...q.record(star.id), retry: false, enabled: !star.id.startsWith("@") });
  const vocab = useQuery(q.vocab(star.object ? "entity_class" : "kind"));
  const p = rec.data?.payload as
    | { summary_plain?: LangString; description?: LangString; body?: LangString }
    | undefined;
  const body = star.kind === "note" && !star.object ? pickText(p?.body, i18n.language) : "";
  const line = body || pickText(p?.summary_plain, i18n.language) || pickText(p?.description, i18n.language);
  return (
    <section
      className={floating ? "starcard home__card" : "starcard"}
      aria-label={t("sky.selected", { context: star.object ? "entity" : "atom" })}
    >
      <div className="starcard__top">
        <KindChip
          kind={star.kind}
          target={star.object ? "entity" : "atom"}
          label={kindLabel(vocab.data, star.kind, i18n.language)}
        />
        {rec.data?.recorded_at && (
          <time
            className="muted starcard__meta"
            dateTime={rec.data.recorded_at}
            title={t("sky.revision_date")}
          >
            {formatDate(rec.data.recorded_at, i18n.language)}
          </time>
        )}
      </div>
      <h3>{star.label}</h3>
      {line && line.trim() !== star.label.trim() && <p className="starcard__preview">{line}</p>}
      {star.author && (
        <p className="muted starcard__meta" data-author={star.author}>
          {t(`roles.author_${star.author}`)}
        </p>
      )}
      {!star.object && !star.id.startsWith("@") && <RoleBlock atom={star.id} scope={authorScope} />}
      <div className="starcard__acts">
        <Link className="pillbtn" {...recordPath(star.id)}>
          {t("sky.open")}
        </Link>
        {onAround && (
          <button type="button" className="navlink" onClick={() => onAround(star.id)}>
            <Icon name="stack" />
            {t("sky.around")}
          </button>
        )}
        <Link
          className="navlink"
          to="/new"
          search={star.object ? { about: star.id } : { related: star.id }}
          state={{ fromMapCard: true }}
        >
          <Icon name="plus" />
          {t(star.object ? "sky.note_about" : "sky.note_linked")}
        </Link>
      </div>
      <button
        type="button"
        className="starcard__toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded(!expanded)}
      >
        {t("sky.record_links", { total: star.degree })}
        <Icon name="down" size={14} />
      </button>
      <div id={panelId} hidden={!expanded}>
        {expanded && <MapLinks sky={sky} star={star} onFollow={onFollow} />}
      </div>
    </section>
  );
}

function MapLinks({ sky, star, onFollow }: { sky: Sky; star: Star; onFollow: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const notePrefix = useId();
  const rows = useMemo(
    () =>
      sky.links.flatMap(({ source, target, rel }) => {
        if (source !== star.id && target !== star.id) return [];
        const direction = source === star.id ? "out" : "in";
        const other = sky.byId.get(direction === "out" ? target : source);
        if (!other) return [];
        return [
          {
            key: JSON.stringify([other.id, rel, direction]),
            other,
            rel,
            direction,
            structural: rel === "about" || rel === "derived_from",
          },
        ];
      }),
    [sky, star.id],
  );
  const vocab = useQuery({ ...q.vocab("rel"), enabled: rows.length > 0 });
  const links = useQuery({
    ...q.links(star.id),
    enabled: !star.id.startsWith("@") && rows.some((r) => !r.structural),
  });
  const notes = useMemo(
    () =>
      new Map(
        links.data?.map((link) => [JSON.stringify([link.other.ref, link.rel, link.direction]), link.note]),
      ),
    [links.data],
  );

  if (!rows.length) return <p className="muted starcard__meta">{t("sky.no_map_links")}</p>;
  return (
    <>
      <p className="muted starcard__meta">{t("sky.on_map", { count: rows.length })}</p>
      <ul className="starcard__links">
        {rows.map(({ key, other, rel, direction, structural }, index) => {
          const label =
            pickText(vocab.data?.find((v) => v.code === rel)?.label, i18n.language) ||
            t(`record.rel.${rel}`, { defaultValue: rel });
          // The service also returns localized text for saved link notes.
          const note = !structural && pickText(notes.get(key), i18n.language).trim();
          const noteId = note ? `${notePrefix}-${index}` : undefined;
          return (
            <li key={key}>
              <button type="button" onClick={() => onFollow(other.id)} aria-describedby={noteId}>
                <span className="muted starcard__meta">
                  {t(structural ? "sky.record_field" : "sky.explicit_link")} · {t(`record.${direction}`)} ·{" "}
                  {label}
                </span>
                <span>{other.label}</span>
              </button>
              {note && (
                <p id={noteId} className="starcard__meta">
                  {t("sky.recorded_note", { note })}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
