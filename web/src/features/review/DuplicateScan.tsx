// «Найти дубликаты» по кнопке (G20; спецификация 2026-12-15-amemo-duplicates-design, «Найти существующие»): тот же
// обход, что у Каталиста. Пары ждут молча: в «Вам» их нет, их открывает итог обхода — одна строка; явные —
// ещё и в группе над очередью.
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { refreshAfterMerge, scanDuplicates } from "../../api/queries/duplicates";
import { IconButton } from "../../ui/IconButton";
import "./i18n/load";

type Done = Awaited<ReturnType<typeof scanDuplicates>>;

export function DuplicateScan() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await scanDuplicates());
      refreshAfterMerge(qc);
    } catch (e) {
      setError(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  const found = done ? done.queued.length : 0;
  const merged = done ? done.merged.length : 0;
  const text = busy
    ? t("dup.scan_busy")
    : done && done.stopped && !found && !merged
      ? t("dup.scan_partial") // поиск прерван по сроку: проверена часть записей, а не «дубликатов нет» (D1)
      : done
        ? [
            !found && !merged ? t("dup.scan_none") : null,
            merged ? t("dup.scan_merged", { count: merged }) : null,
            done.stopped ? t("dup.scan_more") : null,
          ]
            .filter(Boolean)
            .join(" · ")
        : null;
  return (
    <span className="dupscan">
      <IconButton icon="merge" label={t("dup.scan")} isDisabled={busy} onPress={run} />
      {(found > 0 || text) && (
        <span className="dupscan__text muted" role="status">
          {found > 0 && (
            <Link to="/review" search={{ reason: "duplicate" } as never} className="linkbtn">
              {t("dup.scan_found", { count: found })}
            </Link>
          )}
          {found > 0 && text && " · "}
          {text}
        </span>
      )}
      {error && (
        <span className="fielderr" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
