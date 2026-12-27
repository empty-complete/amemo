// Заявление «раньше я был…» на странице заявившего (net-13): знаком или назван мной — «Говорит: раньше K7QF · Анна ·
// Лаборатория» · «Проверить»; не знаком — серая строка без кнопки; прежней карточки нет, прежний id ответил «нет» или
// ещё пишет — по строке. Само заявление ничего не меняет: соединяет только «Один человек» в окне «Проверить». Обе
// карточки уже называют друг друга (both) — сверять нечего: «Один человек» и «Нет» стоят у самой строки.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { dayText } from "../../ui/format";
import { Leaving } from "../../ui/Leaving";
import { crystalsOf, type PersonPage, shortId } from "./api";
import { CheckWindow } from "./CheckWindow";
import "./i18n/load";
import "./people.css";

const day = (iso: string, lang: string) => dayText(`${iso}T00:00:00`, lang);

export function Claim({
  page,
  onSame,
  onNo,
}: {
  page: PersonPage;
  onSame: (old: string) => void;
  onNo: (old: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const claim = page.claim;
  if (!claim) return null;
  const old = claim.who;
  return (
    <div className="people__claim">
      {claim.check && old ? (
        <>
          <span>
            {t("people.claim.says", {
              id: shortId(claim.was),
              name: claim.name ?? "",
              crystal: crystalsOf(claim.met),
            })}
          </span>
          <Button size="sm" variant="outline" onPress={() => setOpen(true)}>
            {t("people.claim.check")}
          </Button>
        </>
      ) : claim.both && old ? (
        <>
          <span>
            {t("people.claim.says", {
              id: shortId(claim.was),
              name: claim.name ?? "",
              crystal: crystalsOf(claim.met),
            })}
          </span>
          <Button size="sm" variant="outline" onPress={() => onSame(old)}>
            {t("people.claim.same")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => onNo(old)}>
            {t("people.claim.no")}
          </Button>
        </>
      ) : (
        <span className="people__muted">{t("people.claim.unknown", { id: shortId(claim.was) })}</span>
      )}
      {!claim.old && <span className="people__muted">{t("people.claim.no_old")}</span>}
      {claim.denied && (
        <span className="people__muted">
          {t("people.claim.denied", { date: day(claim.denied, i18n.language) })}
        </span>
      )}
      {claim.writes && (
        <span className="people__muted">
          {t("people.claim.writes", { date: day(claim.writes, i18n.language) })}
        </span>
      )}
      <Leaving>
        {open && old && (
          <CheckWindow
            claim={claim}
            newId={claim.id}
            onClose={() => setOpen(false)}
            onSame={() => {
              setOpen(false);
              onSame(old);
            }}
            onNo={() => {
              setOpen(false);
              onNo(old);
            }}
          />
        )}
      </Leaving>
    </div>
  );
}
