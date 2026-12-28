import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type RefObject, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { Unfold } from "../../ui/Fold";
import { FoldPanel } from "../../ui/FoldPanel";
import { Icon } from "../../ui/icons";
import { KindChip } from "../../ui/KindChip";
import { pickText } from "../../ui/lang";
import { fadeBehind, riseIn } from "../../ui/motion/slide";
import { useKindVocab } from "../crystals/kindVocab";
import { kindLabel, recordPath } from "../records/RecordLinks";
import { MapVersionLine } from "../versions/marks";
import type { MapModel, MapNode } from "./model";
/** Selection preview shared by the map and the record neighbourhood. */
export function MapCard({
  node,
  model,
  onFollow,
  onAround,
  onFold,
  after,
}: {
  node: MapNode;
  model: MapModel;
  onFollow: (id: string) => void;
  onAround?: (id: string) => void;
  /** Only the floating card folds. The point stays selected on the map. */
  onFold?: () => void;
  /** Whether a card stood here a moment ago: then this one is there at once, and that one fades over it. */
  after?: RefObject<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!after?.current) riseIn(el, 8, 220);
    const place = el.parentElement;
    return () => fadeBehind(el, 120, place);
  }, [after]);
  const panelId = useId();
  const cardId = useId();
  // временный атом (@new-…) ещё не записана — читать нечего
  const rec = useQuery({ ...q.record(node.id), retry: false, enabled: !node.id.startsWith("@") });
  const vocab = useKindVocab(rec.data?.crystal?.id);
  return (
    <section
      ref={box}
      id={cardId}
      className={onFold ? "mapcard home__card" : "mapcard"}
      aria-label={t("map.selected")}
    >
      <div className="mapcard__top">
        <KindChip kind={node.kind} label={kindLabel(vocab.data, node.kind, i18n.language)} />
        {rec.data?.crystal && <CrystalLabel name={rec.data.crystal.name} />}
        {onFold && <FoldPanel panel={cardId} name={t("map.selected")} onPress={onFold} />}
      </div>
      <h3>{node.label}</h3>
      {rec.data && <MapVersionLine recordRef={node.id} versions={rec.data.versions} />}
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
        <Link className="navlink" to="/new" search={{ about: node.id }} state={{ fromMapCard: true }}>
          <Icon name="plus" />
          {t("map.note_about")}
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
