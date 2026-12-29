// Ответ Каталиста на «найди дубликаты» (G19; спецификация 2026-12-15-amemo-duplicates-design, «Интерфейс»): пары
// карточками с двумя делами — «Оставить обе» и «Объединить», как в «Новом».
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { createdAt, markDistinct, refreshAfterMerge } from "../../api/queries/duplicates";
import type { components } from "../../api/schema";
import { FirstLine } from "../../ui/FirstLine";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { MergeDialog } from "../record/MergeDialog";
import "../review/duplicate.css";
import "./i18n/load";
import { Acts, Card } from "./Card";

type Pair = NonNullable<components["schemas"]["ChatTurn"]["duplicates"]>[number];

function PairCard({ pair }: { pair: Pair }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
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
      await markDistinct({ a: pair.a.ref, b: pair.b.ref, ...(pair.item ? { review_item: pair.item } : {}) });
      refreshAfterMerge(qc);
      setDone("different");
    } catch (e) {
      setError(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  // Дата помогает различить записи, только если они созданы в разные дни.
  const a = createdAt(pair.a.ref);
  const b = createdAt(pair.b.ref);
  const dates = a && b && formatDate(a, i18n.language) !== formatDate(b, i18n.language);
  const side = (s: Pair["a"], at: string | null) => {
    return (
      <div className="chatdup__side">
        <p>
          <Link to="/atom/$ref" params={{ ref: s.ref }} className="chatdup__name">
            {s.label}
          </Link>
          {/* the date goes to the next line whole */}
          {dates && at && (
            <>
              {" "}
              <span className="muted chatdup__date">{formatDate(at, i18n.language, true)}</span>
            </>
          )}
        </p>
        <FirstLine recordRef={s.ref} />
      </div>
    );
  };
  return (
    <Card label={`${pair.a.label} · ${pair.b.label}`} className="chatdup">
      {side(pair.a, a)}
      {side(pair.b, b)}
      {error && (
        <p className="fielderr" role="alert">
          {error}
        </p>
      )}
      {outcome ? (
        <p className={done ? "clearpairs__head shows" : "clearpairs__head"} role="status">
          <Icon name="check" />
          <span>{outcome}</span>
        </p>
      ) : (
        <Acts>
          <Button size="sm" variant="outline" isDisabled={busy} onPress={different}>
            {t("dup.keep_both")}
          </Button>
          <Button size="sm" variant="outline" isDisabled={busy} onPress={() => setMerging(true)}>
            {t("dup.merge")}
          </Button>
        </Acts>
      )}
      <Leaving>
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
      </Leaving>
    </Card>
  );
}

export function DuplicatePairs({ pairs }: { pairs: Pair[] }) {
  const { t } = useTranslation();
  return (
    <ul className="chatdups" aria-label={t("dup.chat_pairs")}>
      {pairs.map((p) => (
        <li key={`${p.a.ref}-${p.b.ref}`}>
          <PairCard pair={p} />
        </li>
      ))}
    </ul>
  );
}
