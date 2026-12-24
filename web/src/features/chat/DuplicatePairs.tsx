// Ответ Каталиста на «найди дубликаты» (G19; спецификация 2026-12-15-amemo-duplicates-design, «Интерфейс»): пары
// карточками с теми же действиями, что в очереди проверки, — «Объединить» (то же окно) и «Это разные».
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import {
  createdAt,
  markDistinct,
  refreshAfterMerge,
} from "../../api/queries/duplicates";
import type { components } from "../../api/schema";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { MergeDialog } from "../record/MergeDialog";
import { kindLabel } from "../records/RecordList";
import "../review/duplicate.css";
import "./i18n/load";

type Pair = NonNullable<
  components["schemas"]["ChatTurn"]["duplicates"]
>[number];

function PairCard({ pair }: { pair: Pair }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const vocab = useQuery(q.vocab("kind"));
  const [merging, setMerging] = useState(false);
  // исход приходит с сервера (pair.state) и переживает перезагрузку; done — только пока история не перечитана:
  // новый pair.state его сбрасывает, так отмена объединения на странице записи возвращает кнопки (M22)
  const [done, setDone] = useState<"merged" | "different" | null>(null);
  const [seen, setSeen] = useState(pair.state);
  if (seen !== pair.state) {
    setSeen(pair.state);
    setDone(null);
  }
  const shown = done ?? (pair.state === "open" ? null : pair.state);
  const outcome = shown && t(`dup.state.${shown}`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const different = async () => {
    setBusy(true);
    setError(null);
    try {
      await markDistinct({
        a: pair.a.ref,
        b: pair.b.ref,
        ...(pair.item ? { review_item: pair.item } : {}),
      });
      refreshAfterMerge(qc);
      setDone("different");
    } catch (e) {
      setError(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  // имя — обычная ссылка, которая переносится; рядом — когда запись создана: так две записи с одним именем
  // различаются на взгляд (M11, M12)
  const side = (s: Pair["a"]) => {
    const at = createdAt(s.ref);
    return (
      <span className="chatdup__side">
        <Link to="/atom/$ref" params={{ ref: s.ref }} className="chatdup__name">
          {s.label}
        </Link>
        {at && (
          <span className="muted">
            {" "}
            · {formatDate(at, i18n.language, true)}
          </span>
        )}
      </span>
    );
  };
  const names = `${pair.a.label} · ${pair.b.label}`;
  return (
    <li className="clearpairs__pair chatdup">
      <div className="chatdup__names">
        {side(pair.a)}
        {side(pair.b)}
      </div>
      <span className="muted">
        {kindLabel(vocab.data, pair.a.kind, i18n.language)} ·{" "}
        {t(`dup.rule.${pair.rule}`)}
      </span>
      {pair.claim && pair.state === "open" && (
        <span className="muted">
          {t("dup.claim", { reason: pair.claim.reason })}
        </span>
      )}
      {outcome ? (
        <p className="clearpairs__head" role="status">
          <Icon name="check" />
          <span>{outcome}</span>
        </p>
      ) : (
        <fieldset className="clearpairs__acts chatdup__acts" aria-label={names}>
          <Button
            size="sm"
            className="pillbtn"
            isDisabled={busy}
            onPress={() => setMerging(true)}
          >
            <Icon name="merge" />
            {t("dup.merge")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            isDisabled={busy}
            onPress={different}
          >
            <Icon name="cross" />
            {t("dup.different")}
          </Button>
          {pair.item && (
            <Link
              to="/review/$itemId"
              params={{ itemId: pair.item }}
              className="navlink"
            >
              {t("dup.clear_open")}
            </Link>
          )}
        </fieldset>
      )}
      {error && (
        <p className="fielderr" role="alert">
          {error}
        </p>
      )}
      {merging && (
        <MergeDialog
          current={{ ref: pair.a.ref, label: pair.a.label }}
          other={{ ref: pair.b.ref, label: pair.b.label }}
          kind={pair.a.kind}
          reviewItem={pair.item ?? undefined}
          onClose={() => setMerging(false)}
          onMerged={() => {
            setMerging(false);
            setDone("merged");
          }}
        />
      )}
    </li>
  );
}

export function DuplicatePairs({ pairs }: { pairs: Pair[] }) {
  const { t } = useTranslation();
  return (
    <ul className="clearpairs__list chatdups" aria-label={t("dup.chat_pairs")}>
      {pairs.map((p) => (
        <PairCard key={`${p.a.ref}-${p.b.ref}`} pair={p} />
      ))}
    </ul>
  );
}
