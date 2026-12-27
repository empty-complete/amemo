import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { Unfold } from "../../ui/Fold";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { KindChip } from "../../ui/KindChip";
import { type LangString, pickText } from "../../ui/lang";
import { useKindVocab } from "../crystals/kindVocab";
import { kindLabel, recordPath } from "../records/RecordList";
import { MapVersionLine } from "../versions/marks";
import type { MapModel, MapNode } from "./model";
import { RoleBlock } from "./RoleBlock";
import type { AuthorScope } from "./roles";

/** Selection preview shared by the map and the record neighbourhood. */
export function MapCard({
  node,
  model,
  onFollow,
  onAround,
  floating = false,
  authorScope = "all",
}: {
  node: MapNode;
  model: MapModel;
  onFollow: (id: string) => void;
  onAround?: (id: string) => void;
  floating?: boolean;
  /** Author scope of the map (All / Mine / Agents): the role is counted in it. */
  authorScope?: AuthorScope;
}) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  // временный атом (@new-…) ещё не записана — читать нечего
  const rec = useQuery({ ...q.record(node.id), retry: false, enabled: !node.id.startsWith("@") });
  const vocab = useKindVocab(rec.data?.crystal?.id);
  const p = rec.data?.payload as
    | { summary_plain?: LangString; description?: LangString; body?: LangString }
    | undefined;
  const body = node.kind === "note" && !node.object ? pickText(p?.body, i18n.language) : "";
  const line = body || pickText(p?.summary_plain, i18n.language) || pickText(p?.description, i18n.language);
  return (
    <section className={floating ? "mapcard home__card" : "mapcard"} aria-label={t("map.selected")}>
      <div className="mapcard__top">
        <KindChip kind={node.kind} label={kindLabel(vocab.data, node.kind, i18n.language)} />
        {rec.data?.recorded_at && (
          <time
            className="muted mapcard__meta"
            dateTime={rec.data.recorded_at}
            title={t("map.revision_date")}
          >
            {formatDate(rec.data.recorded_at, i18n.language)}
          </time>
        )}
      </div>
      <h3>{node.label}</h3>
      {line && line.trim() !== node.label.trim() && <p className="mapcard__preview">{line}</p>}
      {node.author && (
        <p className="muted mapcard__meta" data-author={node.author}>
          {t(`roles.author_${node.author}`)}
        </p>
      )}
      {rec.data && <MapVersionLine recordRef={node.id} versions={rec.data.versions} />}
      {!node.object && !node.id.startsWith("@") && <RoleBlock atom={node.id} scope={authorScope} />}
      <div className="mapcard__acts">
        <Link className="pillbtn" {...recordPath(node.id)}>
          {t("map.open")}
        </Link>
        {onAround && (
          <button type="button" className="navlink" onClick={() => onAround(node.id)}>
            <Icon name="stack" />
            {t("map.around")}
          </button>
        )}
        <Link
          className="navlink"
          to="/new"
          search={node.object ? { about: node.id } : { related: node.id }}
          state={{ fromMapCard: true }}
        >
          <Icon name="plus" />
          {t(node.object ? "map.note_about" : "map.note_linked")}
        </Link>
      </div>
      <button
        type="button"
        className="mapcard__toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded(!expanded)}
      >
        {t("map.record_links", { total: node.degree })}
        <Icon name="down" size={14} />
      </button>
      <Unfold open={expanded} id={panelId}>
        <MapLinks model={model} node={node} onFollow={onFollow} />
      </Unfold>
    </section>
  );
}

function MapLinks({
  model,
  node,
  onFollow,
}: {
  model: MapModel;
  node: MapNode;
  onFollow: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const notePrefix = useId();
  const rows = useMemo(
    () =>
      model.links.flatMap(({ source, target, rel }) => {
        if (source !== node.id && target !== node.id) return [];
        const direction = source === node.id ? "out" : "in";
        const other = model.byId.get(direction === "out" ? target : source);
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
    [model, node.id],
  );
  const vocab = useQuery({ ...q.vocab("rel"), enabled: rows.length > 0 });
  const links = useQuery({
    ...q.links(node.id),
    enabled: !node.id.startsWith("@") && rows.some((r) => !r.structural),
  });
  const notes = useMemo(
    () =>
      new Map(
        links.data?.map((link) => [JSON.stringify([link.other.ref, link.rel, link.direction]), link.note]),
      ),
    [links.data],
  );

  if (!rows.length) return <p className="muted mapcard__meta">{t("map.no_map_links")}</p>;
  return (
    <>
      <p className="muted mapcard__meta">{t("map.on_map", { count: rows.length })}</p>
      <ul className="mapcard__links">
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
                <span className="muted mapcard__meta">
                  {t(structural ? "map.record_field" : "map.explicit_link")} · {t(`record.${direction}`)} ·{" "}
                  {label}
                </span>
                <span>{other.label}</span>
              </button>
              {note && (
                <p id={noteId} className="mapcard__meta">
                  {t("map.recorded_note", { note })}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
