// «Не вошло: 2» · «Показать» (spec «Сейчас», «Общий редактор»): the fields of a revision saved outside the room that
// could not join the shared text; everyone in the room sees them, also who came in later. They stay until saved.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import "./i18n/load";

type Place = { field: string; revision?: number | null; by?: string | null };

export function Left({ left }: { left: Place[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <span className="together-left">
      <span className="muted">{t("live.left_out", { count: left.length })}</span>
      <Button size="sm" variant="ghost" onPress={() => setOpen((o) => !o)} aria-expanded={open}>
        {t("live.show")}
      </Button>
      {open && (
        <ul>
          {left.map((p) => (
            <li key={p.field}>
              {t(`review.field.${p.field}`, { defaultValue: p.field })}
              {p.revision ? ` · ${t("live.left_version", { n: p.revision })}` : ""}
              {p.by ? ` · ${p.by}` : ""}
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
