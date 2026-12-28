// Settings → «Документы» → «Библиография» (literature 8.7, lit-25), like Zotero's style manager: the table, «Из
// файла», «Вернуть исходные», «Ещё стили», and one quiet line under it that the CC BY-SA licence of the CSL styles
// asks for.
// «Убрать» takes the row at once; «Стиль убран.» with «Вернуть» stays until the next change.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { type ReferenceStyle, referenceApi, type StyleTable, styleApi } from "../../api/references";
import { Leaving } from "../../ui/Leaving";
import { RegionState } from "../../ui/RegionState";
import { AddStyle } from "./AddStyle";
import { MoreStyles } from "./MoreStyles";
import { StylesTable } from "./StylesTable";
import "./i18n/load";
import "./styles.css";

export default function StylesSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const table = useQuery({ queryKey: ["reference-styles"], queryFn: referenceApi.styles });
  const [removed, setRemoved] = useState<ReferenceStyle | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  // a replaced file prints other lines under the same id: an open «Список» asks again
  const put = (next: StyleTable) => {
    qc.setQueryData(["reference-styles"], { styles: next.styles, last: next.last });
    void qc.invalidateQueries({ queryKey: ["reference-list"] });
  };
  async function change(work: () => Promise<StyleTable>, after?: (next: StyleTable) => void) {
    setBusy(true);
    try {
      const next = await work();
      put(next);
      after?.(next);
    } finally {
      setBusy(false);
    }
  }
  if (table.isPending) return <RegionState state="loading" />;
  if (table.isError)
    return (
      <RegionState
        state="error"
        message={errorText(table.error, t("region.offline"))}
        retry={() => table.refetch()}
      />
    );
  return (
    <div className="styles-set">
      <StylesTable
        styles={table.data.styles}
        busy={busy}
        onRemove={(s) =>
          void change(
            () => styleApi.remove(s.id),
            () => setRemoved(s),
          )
        }
      />
      {removed && (
        <p className="styles-set__line" role="status">
          {t("styles.removed")}
          <Button
            size="sm"
            variant="ghost"
            isDisabled={busy}
            onPress={() =>
              void change(
                () => styleApi.undo(removed.id),
                () => setRemoved(null),
              )
            }
          >
            {t("styles.do.undo")}
          </Button>
        </p>
      )}
      <div className="styles-set__acts">
        <AddStyle disabled={busy} onAdded={(next) => (put(next), setRemoved(null))} />
        <Button
          size="sm"
          variant="outline"
          isDisabled={busy}
          onPress={() => void change(styleApi.restore, () => setRemoved(null))}
        >
          {t("styles.do.restore")}
        </Button>
        <Button size="sm" variant="outline" onPress={() => setMore(true)}>
          {t("styles.do.more")}
        </Button>
      </div>
      <p className="styles-set__credit">
        <a href="https://citationstyles.org/" target="_blank" rel="noreferrer">
          {t("styles.credit")}
        </a>
      </p>
      <Leaving>{more && <MoreStyles onClose={() => setMore(false)} onAdded={put} />}</Leaving>
    </div>
  );
}
