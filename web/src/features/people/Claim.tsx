// Только «Один человек» соединяет записи. Если обе карточки называют друг друга, ответить можно прямо здесь.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { dayText } from "../../ui/format";
import { Leaving } from "../../ui/Leaving";
import { nameOf, type PersonPage, shortId } from "./api";
import { CheckWindow, Numbers } from "./CheckWindow";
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
  const question = t("people.claim.says", {
    name: nameOf(page) || shortId(claim.id),
    before: claim.name || claim.before?.name || shortId(claim.was),
  });
  return (
    <div className="people__claim">
      {claim.check && old ? (
        <>
          <span>{question}</span>
          <Button size="sm" variant="outline" onPress={() => setOpen(true)}>
            {t("people.claim.check")}
          </Button>
        </>
      ) : claim.both && old ? (
        <>
          <span>{question}</span>
          <Numbers claim={claim} />
          <Button size="sm" variant="ghost" onPress={() => onNo(old)}>
            {t("people.claim.no")}
          </Button>
          <Button size="sm" variant="outline" onPress={() => onSame(old)}>
            {t("people.claim.same")}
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
            question={question}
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
