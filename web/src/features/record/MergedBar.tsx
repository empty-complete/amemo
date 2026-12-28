// Полоса объединения на странице записи (спецификация дубликатов): «Объединено в запись: название» у заменённой записи,
// «Объединено: название» у остающейся после свежего объединения; «Отменить» — пока отмена возможна.
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { createdAt, refreshAfterMerge, undoMergeOf } from "../../api/queries/duplicates";
import type { components } from "../../api/schema";
import { formatDate } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { recordPath } from "../records/RecordLinks";
import "./merge.css";

type Merges = components["schemas"]["RecordMerges"];
type MergeView = components["schemas"]["MergeView"];

function Row({
  m,
  into,
  person,
  retired,
}: {
  m: MergeView;
  into: boolean;
  person: boolean;
  retired: string;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const made = createdAt(m.ref);
  const [error, setError] = useState<string | null>(null);
  const undo = async () => {
    setError(null);
    try {
      await undoMergeOf(retired);
      refreshAfterMerge(qc);
    } catch (e) {
      setError(errorText(e, t("region.offline")));
    }
  };
  return (
    <p className="mergebar" role="note">
      <Icon name="merge" />
      <span>
        {into ? t("merge.into") : t("merge.from")} <Link {...recordPath(m.ref)}>{m.label ?? m.ref}</Link>
        {made && <span className="muted"> · {formatDate(made, i18n.language, true)}</span>}
        {m.auto && <span className="muted"> · {t("merge.by_catalyst")}</span>}
      </span>
      {person && m.undoable && (
        <IconButton icon="history" label={t("merge.undo")} className="mergebar__undo" onPress={undo} />
      )}
      {person && !m.undoable && m.why && (
        <span className="muted mergebar__why">{t(`merge.why.${m.why}`)}</span>
      )}
      {error && (
        <span className="fielderr" role="alert">
          {error}
        </span>
      )}
    </p>
  );
}

export function MergedBar({
  merge,
  person,
  recordRef,
}: {
  merge?: Merges;
  person: boolean;
  recordRef: string;
}) {
  if (!merge) return null;
  return (
    <>
      {merge.into && <Row m={merge.into} into person={person} retired={recordRef} />}
      {merge.merged
        .filter((m) => m.undoable)
        .map((m) => (
          <Row key={m.ref} m={m} into={false} person={person} retired={m.ref} />
        ))}
    </>
  );
}
