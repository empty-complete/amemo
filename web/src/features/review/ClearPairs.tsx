// Явные пары дубликатов одной группой (рецензия PR #197, H1): список пар и одно действие «Объединить все явные (N)»
// с отменой. Каждая пара — своё объединение; остальные пары разбираются по одной в очереди.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { dup, mergeClear, refreshAfterMerge, undoMerge } from "../../api/queries/duplicates";
import { Icon } from "../../ui/icons";
import "./duplicate.css";

export function ClearPairs() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const group = useQuery(dup.clear());
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const items = group.data?.items ?? [];
  if (!items.length && !done) return null;
  const merge = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await mergeClear(items.map((i) => ({ item: i.item, version: i.version })));
      setDone(r.merged.map((m) => m.id));
      refreshAfterMerge(qc);
    } catch (e) {
      setError(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  const undo = async () => {
    if (!done) return;
    setBusy(true);
    try {
      for (const id of done) await undoMerge(id);
      setDone(null);
      refreshAfterMerge(qc);
    } catch (e) {
      setError(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="clearpairs" aria-label={t("dup.clear_title")}>
      {done ? (
        <p className="clearpairs__head" role="status">
          <Icon name="check" />
          <span>{t("dup.clear_done", { count: done.length })}</span>
          <Button size="sm" variant="ghost" isDisabled={busy} onPress={undo}>
            <Icon name="history" />
            {t("dup.clear_undo")}
          </Button>
        </p>
      ) : (
        <>
          <p className="clearpairs__head">
            <Icon name="merge" />
            <span>{t("dup.clear_head", { count: items.length })}</span>
            <Button size="sm" variant="ghost" aria-expanded={open} onPress={() => setOpen((o) => !o)}>
              {open ? t("dup.clear_hide") : t("dup.clear_show")}
            </Button>
          </p>
          {open && (
            <>
              <ul className="clearpairs__list">
                {items.map((i) => (
                  <li key={i.item}>
                    {i.retired.label ?? i.retired.ref} → {i.survivor.label ?? i.survivor.ref}
                  </li>
                ))}
              </ul>
              <p className="muted">{t("dup.clear_after")}</p>
              <Button size="sm" className="pillbtn" isDisabled={busy} onPress={merge}>
                <Icon name="merge" />
                {t("dup.clear_merge", { count: items.length })}
              </Button>
            </>
          )}
        </>
      )}
      {error && (
        <p className="fielderr" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
