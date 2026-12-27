// Похожие записи под полем записи (спецификация дубликатов): при создании вещи (вид, который называет вещь, —
// человек, организация, документ…) — уже есть запись того же вида с тем же названием. Запись не блокируется:
// человек открывает найденное или пишет новую, как обычно.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { createdAt, dup } from "../../api/queries/duplicates";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { useKindVocab } from "../crystals/kindVocab";
import { FirstLine } from "../record/FirstLine";
import { recordPath } from "../records/RecordList";

const WAIT = 300; // мс после ввода: запрос не идёт на каждую букву

/** Вид называет вещь: naming из словаря (thing, person); старый словарь без поля — семья object. */
export function namesThing(entry: { naming?: string; family?: string } | undefined): boolean {
  if (!entry) return false;
  if (entry.naming) return entry.naming !== "none";
  return entry.family === "object";
}

export function SameNameHint({
  kind,
  label,
  exclude,
  crystal,
}: {
  kind: string;
  label: string;
  exclude?: string | null;
  /** The crystal the record is written into: «Уже есть» looks there. */
  crystal?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const vocab = useKindVocab(crystal);
  const entry = (vocab.data as { code: string; naming?: string; family?: string }[] | undefined)?.find(
    (e) => e.code === kind,
  );
  const thing = namesThing(entry);
  const [typed, setTyped] = useState(label);
  useEffect(() => {
    const id = setTimeout(() => setTyped(label), WAIT);
    return () => clearTimeout(id);
  }, [label]);
  const found = useQuery({
    ...dup.candidates(kind, typed, exclude, crystal),
    enabled: thing && typed.trim().length > 1,
  });
  const items = thing ? (found.data?.items ?? []) : [];
  if (!items.length) return null;
  return (
    <div className="samename" role="status">
      <Icon name="merge" />
      <span>{t("dup.already")}:</span>
      <ul>
        {items.map((c) => (
          <li key={c.ref}>
            <Link {...recordPath(c.ref)}>{c.label ?? c.ref}</Link>
            {createdAt(c.ref) && (
              <span className="muted"> · {formatDate(createdAt(c.ref) as string, i18n.language)}</span>
            )}
            <FirstLine recordRef={c.ref} className="samename__line" />
          </li>
        ))}
      </ul>
    </div>
  );
}
