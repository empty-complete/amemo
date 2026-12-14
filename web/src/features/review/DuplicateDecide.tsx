// Решение по паре «дубликат» (спецификация дубликатов): «Объединить» — окно с объединённым текстом, «Это разные» —
// пара больше не предлагается, «Позже» — к следующему пункту, пункт остаётся.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { markDistinct, refreshAfterMerge } from "../../api/queries/duplicates";
import { Icon } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { MergeDialog } from "../record/MergeDialog";

export function DuplicateDecide({
  itemId,
  onSkip,
  onDone,
}: {
  itemId: string;
  onSkip: () => void;
  onDone: (text: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const v = useQuery(q.reviewItem(itemId));
  const [merging, setMerging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pair = v.data?.pair;
  const record = v.data?.record;
  const name = (p: unknown, ref: string) =>
    pickText((p as { label?: LangString }).label, i18n.language) || ref;
  const different = async () => {
    if (!pair || !record) return;
    setError(null);
    try {
      await markDistinct({ a: pair.other.ref, b: record.ref, review_item: itemId });
      refreshAfterMerge(qc);
      onDone(t("dup.done_different"));
    } catch (e) {
      setError(errorText(e, t("region.offline")));
    }
  };
  return (
    <fieldset className="decide">
      <legend className="sr-only">{t("dup.title")}</legend>
      <Button variant="ghost" onPress={onSkip} aria-describedby="dup-after-later">
        <Icon name="clock" />
        {t("dup.later")}
      </Button>
      <Button variant="outline" isDisabled={!pair} onPress={different} aria-describedby="dup-after-different">
        <Icon name="cross" />
        {t("dup.different")}
      </Button>
      <Button
        className="pillbtn"
        isDisabled={!pair}
        onPress={() => setMerging(true)}
        aria-describedby="dup-after-merge"
      >
        <Icon name="merge" />
        {t("dup.merge")}
      </Button>
      <ul className="decide__after muted">
        <li id="dup-after-merge">{t("dup.after_merge")}</li>
        <li id="dup-after-different">{t("dup.after_different")}</li>
        <li id="dup-after-later">{t("review.after_skip")}</li>
      </ul>
      {error && (
        <p className="fielderr" role="alert">
          {error}
        </p>
      )}
      {merging && pair && record && (
        <MergeDialog
          current={{ ref: record.ref, label: name(record.payload, record.ref) }}
          other={{ ref: pair.other.ref, label: name(pair.other.payload, pair.other.ref) }}
          kind={String((record.payload as { kind?: string }).kind ?? "")}
          reviewItem={itemId}
          onClose={() => setMerging(false)}
          onMerged={() => onDone(t("dup.done_merged"))}
        />
      )}
    </fieldset>
  );
}
