// «Показать визитку» в окне подключения (net-12; «Что видит человек», «Окно подключения»): переключатель под полем
// «Имя», выключен. Включён — поле «О себе», если визитки ещё нет. Своей строки нет: «Визитку могут передать дальше.»
// и «Видно, что вы здесь.» — за значком «i». У сервера без визиток переключателя нет; визитки ещё нет, а секрет
// заперт или его нет — тоже: без пароля подписать нечем, путь — строка «Визитка» в Профиле.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { InfoTip } from "../../ui/InfoTip";
import { Switch } from "../settings/Row";
import { keepDraft, ownCard, PEOPLE, showCard } from "./api";
import "./i18n/load";
import "./people.css";

// people-5: `touched` — the person changed «О себе» here; until then the field shows the kept draft and the card
// is signed with it, so a text kept by «Убрать» is never replaced by an empty one
export type CardChoice = { on: boolean; about: string; touched?: boolean };

const LOCKED = new Set(["locked", "absent", "missing", "no_work"]);

/** The switch and the field; null when the card cannot be shown from here. */
export function ConnectCard({ value, onChange }: { value: CardChoice; onChange: (v: CardChoice) => void }) {
  const own = useQuery(ownCard);
  const me = useQuery({
    queryKey: ["identity"],
    queryFn: async () => data(await api.GET("/identity")),
    retry: false,
  });
  if (!own.data || !me.data) return null;
  const hasCard = !!own.data.card && !own.data.card.gone;
  if (!hasCard && LOCKED.has(me.data.key?.state ?? "none")) return null;
  return <Fields value={value} onChange={onChange} hasCard={hasCard} draft={own.data.draft.about ?? ""} />;
}

function Fields({
  value,
  onChange,
  hasCard,
  draft,
}: {
  value: CardChoice;
  onChange: (v: CardChoice) => void;
  hasCard: boolean;
  draft: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="people__connect">
      <span className="people__line">
        <Switch
          label={t("people.card.switch")}
          checked={value.on}
          onChange={(on) => onChange({ ...value, on })}
        />
        <span aria-hidden="true">{t("people.card.switch")}</span>
        <InfoTip label={t("people.card.switch")}>
          {t("people.card.line")} {t("people.card.seen")}
        </InfoTip>
      </span>
      {value.on && !hasCard && (
        <label className="people__label">
          <span>{t("people.card.about")}</span>
          <textarea
            className="fld"
            rows={3}
            aria-label={t("people.card.about")}
            placeholder={t("people.card.about_hint")}
            value={value.touched ? value.about : draft}
            maxLength={2000}
            onChange={(e) => onChange({ ...value, about: e.target.value, touched: true })}
          />
        </label>
      )}
    </div>
  );
}

/** After the connection: the card goes to the new crystal too (one signature for all crystals). Only what this screen
 * shows is signed: a card that is there, as it stands, or «О себе». What else waits in the draft stays in it. */
export function useShowAfterConnect() {
  const qc = useQueryClient();
  return async (choice: CardChoice, crystalId: string) => {
    if (!choice.on) return;
    const own = await ownCard.queryFn();
    const here = own.crystals.find((c) => c.crystal_id === crystalId);
    if (!here) return;
    const { about, site, link, was = [] } = own.draft;
    const where = [...new Set([...own.crystals.filter((c) => c.want).map((c) => c.remote), here.remote])];
    const card = own.card && !own.card.gone ? own.card : null;
    const seen = card ? (card.about ?? "") : choice.touched ? choice.about : (about ?? "");
    await keepDraft({
      about: seen,
      ...(site === undefined ? {} : { site: card?.site ?? "" }),
      ...(link === undefined ? {} : { link: card?.link ?? "" }),
      where,
      was,
    });
    try {
      await showCard();
    } finally {
      await keepDraft({ about: card ? (about ?? seen) : seen, site, link, where, was });
    }
    await qc.invalidateQueries({ queryKey: PEOPLE });
  };
}
