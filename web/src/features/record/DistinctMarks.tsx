// Отметки «это разные» на странице записи (рецензия PR #197, H3): утверждение модели или решение человека; человек
// снимает любую — пара снова предлагается.
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshAfterMerge, withdrawDistinct } from "../../api/queries/duplicates";
import type { components } from "../../api/schema";
import { Author } from "../../ui/Author";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { recordPath } from "../records/RecordLinks";
import "./merge.css";

type Mark = NonNullable<components["schemas"]["RecordView"]["distinct"]>[number];

export function DistinctMark({ mark, person }: { mark: Mark; person: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const withdraw = async () => {
    setError(null);
    try {
      await withdrawDistinct(mark.id);
      refreshAfterMerge(qc);
    } catch (e) {
      setError(errorText(e, t("region.offline")));
    }
  };
  return (
    <p className="mergebar" role="note">
      <Icon name="cross" />
      <span>
        {t("dup.marked_other")}{" "}
        <Link {...recordPath(mark.other.ref)}>{mark.other.label ?? mark.other.ref}</Link>
        <span className="muted">
          {" "}
          · {mark.reason} · <Author agent={mark.agent} lang={i18n.language} />
        </span>
      </span>
      {person && <IconButton icon="history" label={t("dup.withdraw")} onPress={withdraw} />}
      {error && (
        <span className="fielderr" role="alert">
          {error}
        </span>
      )}
    </p>
  );
}

export function DistinctMarks({ marks, person }: { marks?: Mark[]; person: boolean }) {
  if (!marks?.length) return null;
  return (
    <>
      {marks.map((m) => (
        <DistinctMark key={m.id} mark={m} person={person} />
      ))}
    </>
  );
}
