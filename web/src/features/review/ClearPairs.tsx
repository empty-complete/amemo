// Явные пары дубликатов одной группой (рецензия PR #197, H1): список пар и одно действие «Объединить все явные (N)»
// с отменой. Каждая пара — своё объединение; остальные пары разбираются по одной в очереди.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { dup, mergeClear, refreshAfterMerge, undoMerge } from "../../api/queries/duplicates";
import type { components } from "../../api/schema";
import { Unfold } from "../../ui/Fold";
import { formatDate } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { kindLabel } from "../records/RecordLinks";
import "./duplicate.css";
import { useKindVocab } from "../crystals/kindVocab";

type Side = components["schemas"]["ClearSide"];

/** Одна запись пары: что отличает её на взгляд — вид, первая строка, папка, когда создана, сколько источников. */
function Side({ side, role }: { side: Side; role: string }) {
  const { t, i18n } = useTranslation();
  const vocab = useKindVocab();
  return (
    <div className="clearpairs__side">
      <span className="muted">{role}</span>
      <span>
        {side.label ?? side.ref}{" "}
        <span className="muted">· {kindLabel(vocab.data, side.kind, i18n.language)}</span>
      </span>
      {side.first_line && <span className="clearpairs__line">{side.first_line}</span>}
      <span className="muted">
        {side.folder ?? t("folders.unfiled")} · {formatDate(side.created_at, i18n.language, true)} ·{" "}
        {t("dup.clear_sources", { count: side.sources })}
      </span>
    </div>
  );
}

export function ClearPairs() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const group = useQuery(dup.clear());
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // пару можно убрать из группы до объединения: она остаётся в очереди отдельным пунктом (D2 перепроверки)
  const [out, setOut] = useState<Set<string>>(new Set());
  const items = (group.data?.items ?? []).filter((i) => !out.has(i.item));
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
          <Unfold open={open}>
            <div className="clearpairs__more">
              <ul className="clearpairs__list">
                {items.map((i) => (
                  <li key={i.item} className="clearpairs__pair">
                    <div className="clearpairs__sides">
                      <Side side={i.retired} role={t("dup.goes")} />
                      <Side side={i.survivor} role={t("dup.stays")} />
                    </div>
                    <span className="clearpairs__acts">
                      <Link to="/review/$itemId" params={{ itemId: i.item }} className="navlink">
                        {t("dup.clear_open")}
                      </Link>
                      <IconButton
                        icon="cross"
                        label={t("dup.clear_out")}
                        onPress={() => setOut((o) => new Set(o).add(i.item))}
                      />
                    </span>
                  </li>
                ))}
              </ul>
              <p className="muted">{t("dup.clear_after")}</p>
              <Button size="sm" className="pillbtn" isDisabled={busy} onPress={merge}>
                <Icon name="merge" />
                {t("dup.clear_merge", { count: items.length })}
              </Button>
            </div>
          </Unfold>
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
