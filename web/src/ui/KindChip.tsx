import { useTranslation } from "react-i18next";
import type { Family } from "./families";
import { useFamily } from "./useFamily";
import "./ui.css";

/** Плашка вида: цвет семьи несёт принадлежность, текст — всегда чернилами. label — слово из словаря (kindLabel):
 * без него на экране стоял бы код. */
export function KindChip({ kind, label }: { kind: string; label: string }) {
  const { t } = useTranslation();
  const family: Family = useFamily()(kind);
  return (
    <span className="kind" data-family={family} data-tip={t(`family.${family}`)}>
      {label}
    </span>
  );
}
