// Карточка записи: вид, название, одна-две строки собственного текста записи, дата и кристалл (когда кристаллов
// больше одного). Открывает запись нажатием или Enter. Вход — ссылка на запись (atm:… или ent:…) и, по желанию,
// краткая сводка, которая уже известна (название и отрывок из ответа Каталиста): её видно, пока запись читается.
// Запись, которую открыть нельзя или которой больше нет, — простая неактивная карточка с причиной.
// Используют ответы Каталиста (features/chat) и пары повторов (feat/duplicates).
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ApiError } from "../api/errors";
import { q } from "../api/queries";
import { atomRef } from "../features/record/ref";
import { kindLabel } from "../features/records/RecordLinks";
import { CrystalLabel } from "./CrystalLabel";
import { plainPreview } from "./format";
import { KindChip } from "./KindChip";
import { pickText } from "./lang";
import { RelativeTime } from "./RelativeTime";
import { sameText, summaryOf, textOf } from "./textOf";
import "./ui.css";
import "./RecordCard.css";
import { useKindVocab } from "../features/crystals/kindVocab";

/** event — only on a card of a news answer: what happened, who did it and when, one muted line. */
export type RecordSummary = { label?: string | null; snippet?: string | null; event?: string | null };

type Payload = { kind?: string; label?: unknown };

/** Причина, по которой карточку нельзя открыть: нет доступа или записи больше нет. */
export function unavailable(error: unknown): "forbidden" | "missing" | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 401 || error.status === 403) return "forbidden";
  if (error.status === 404 || error.status === 410) return "missing";
  return null;
}

export function RecordCard({ refId, summary }: { refId: string; summary?: RecordSummary }) {
  const { t, i18n } = useTranslation();
  const ref = atomRef(refId);
  const view = useQuery({ ...q.record(ref), retry: false });
  const vocab = useKindVocab((view.data as { crystal?: { id?: string } } | undefined)?.crystal?.id);
  const crystals = useQuery(q.crystals());
  const reason = unavailable(view.error);
  const payload = (view.data?.payload ?? {}) as Payload;
  const title = pickText(payload.label as never, i18n.language) || summary?.label || ref;
  // разметка Markdown и исходник формул в двух строках превью не нужны: их знаки убираются
  const known = summary?.snippet ?? "";
  const text = plainPreview(
    textOf(payload, i18n.language) ||
      summaryOf(payload, i18n.language) ||
      (sameText(known, title) ? "" : known),
  );
  if (reason)
    return (
      <div className="reccard reccard--off" aria-disabled="true">
        <span className="reccard__title">{summary?.label || t("recordCard.record")}</span>
        <span className="reccard__text">{t(`recordCard.${reason}`)}</span>
      </div>
    );
  const crystal = (view.data as { crystal?: { name: string } } | undefined)?.crystal;
  const many = (crystals.data?.crystals.length ?? 0) > 1;
  return (
    <Link className="reccard" to="/atom/$ref" params={{ ref }} search={{ view: "human" } as never}>
      <span className="reccard__head">
        {payload.kind && (
          <KindChip kind={payload.kind} label={kindLabel(vocab.data, payload.kind, i18n.language)} />
        )}
        <span className="reccard__title">{title}</span>
      </span>
      {text && <span className="reccard__text">{text}</span>}
      {summary?.event && <span className="reccard__event">{summary.event}</span>}
      {view.data && (
        <span className="reccard__meta">
          <RelativeTime at={view.data.recorded_at} />
          {many && crystal && <CrystalLabel name={crystal.name} />}
        </span>
      )}
    </Link>
  );
}

/** Стопка карточек: список записей — компактно, одна под другой. */
export function RecordCards({
  items,
  label,
}: {
  items: { ref: string; summary?: RecordSummary }[];
  label: string;
}) {
  if (!items.length) return null;
  return (
    <ul className="reccards" aria-label={label}>
      {items.map((item) => (
        <li key={item.ref}>
          <RecordCard refId={item.ref} summary={item.summary} />
        </li>
      ))}
    </ul>
  );
}
