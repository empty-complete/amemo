// The person who is in a field of a shared text now (spec «Сейчас», «Общий редактор»): a dot of their colour and the
// name. Until they leave it nobody else changes that field.
import { useTranslation } from "react-i18next";
import type { RoomPerson } from "./collab";
import { userOf } from "./cursors";
import "./i18n/load";

export function HeldBy({ person }: { person: RoomPerson | null }) {
  const { t } = useTranslation();
  if (!person) return null;
  const { name, color } = userOf(person.name, person.color, t("live.someone"));
  return (
    <span className="heldby" data-tip={t("live.one", { a: name })}>
      <span className="heldby__dot" style={{ background: color }} aria-hidden="true" />
      {name}
    </span>
  );
}
