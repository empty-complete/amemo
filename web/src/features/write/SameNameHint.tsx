// Похожие записи под полем записи (спецификация дубликатов): при создании вещи (вид, который называет вещь, —
// человек, организация, документ…) — уже есть запись того же вида с тем же названием. Запись не блокируется:
// человек открывает найденное или пишет новую, как обычно. В окне «Создать объект» нажатие берёт найденное (onPick).
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { dup } from "../../api/queries/duplicates";
import { FirstLine } from "../../ui/FirstLine";
import { Icon } from "../../ui/icons";
import { useKindVocab } from "../crystals/kindVocab";
import { recordPath } from "../records/RecordLinks";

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
  onPick,
}: {
  kind: string;
  label: string;
  exclude?: string | null;
  /** The crystal the record is written into: «Уже есть» looks there. */
  crystal?: string | null;
  /** The record is wanted for a field: a press takes the present one instead of opening its page. */
  onPick?: (ref: string, label: string) => void;
}) {
  const { t } = useTranslation();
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
      <span className="muted">{t("dup.already")}</span>
      <ul>
        {items.map((c) => {
          const label = c.label ?? c.ref;
          const words = (
            <span className="samename__words">
              <span>{label}</span>
              <FirstLine recordRef={c.ref} />
            </span>
          );
          return (
            <li key={c.ref}>
              {onPick ? (
                <button type="button" onClick={() => onPick(c.ref, label)}>
                  {words}
                  <Icon name="plus" size={13} />
                </button>
              ) : (
                <Link {...recordPath(c.ref)}>
                  {words}
                  <Icon name="chev" size={13} />
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
