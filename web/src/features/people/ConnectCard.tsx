// «Показать Pass Card» в окне подключения (net-12; «Что видит человек», «Окно подключения»): переключатель под полем
// «Имя», выключен. Включён — сама карточка, какой её увидят; пока она не подписана, над ней поле «Чем занимаетесь».
// Своей строки нет: «Участники могут передать карточку дальше.» и «Видно, что вы здесь.» — за значком «i». У сервера
// без карточек переключателя нет; карточки ещё нет, а ключ заперт или его нет — тоже: без пароля подписать нечем,
// путь — карточка в Профиле.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { InfoTip } from "../../ui/InfoTip";
import { IDENTITY } from "../settings/identity/api";
import { Switch } from "../settings/Row";
import { isShown, keepDraft, ownCard, ownFace, PEOPLE, showCard, signedCard } from "./api";
import { PassCard } from "./lazy";
import { ABOUT_MAX, isLong, LINE_MAX } from "./words";
import "./i18n/load";
import "./pass-i18n/load";
import "./people.css";

// people-5: `touched` — the person changed «Чем занимаетесь» here; until then the field shows the kept draft and the
// card is signed with it, so a text kept by «Убрать» is never replaced by an empty one
export type CardChoice = { on: boolean; about: string; touched?: boolean };

const LOCKED = new Set(["locked", "absent", "missing", "no_work"]);

/** The switch and the card; null when the card cannot be shown from here. */
export function ConnectCard({
  value,
  name,
  onChange,
}: {
  value: CardChoice;
  /** the name in the field above: it goes on the card */
  name: string;
  onChange: (v: CardChoice) => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const own = useQuery(ownCard).data;
  const me = useQuery({
    queryKey: IDENTITY,
    queryFn: async () => data(await api.GET("/identity")),
    retry: false,
  }).data;
  if (!own || !me) return null;
  const signed = signedCard(own);
  if (!signed && LOCKED.has(me.key?.state ?? "none")) return null;
  const kept = own.draft.about ?? own.card?.about ?? "";
  const about = value.touched ? value.about : kept;
  const face = { ...ownFace(own, name), ...(signed ? {} : { about }) };
  // another name in the field above: the connection takes it, and the card is signed anew with it
  const renamed = { ...face, name, issued: null, verified: false, draft: true };
  const field = {
    id: ids,
    className: "fld",
    value: about,
    onChange: (e: { target: { value: string } }) =>
      onChange({ ...value, about: e.target.value, touched: true }),
  };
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
      {value.on && !signed && (
        <label className="people__label" htmlFor={ids}>
          <span>{t("pcard.about")}</span>
          {isLong(kept) ? (
            <textarea {...field} rows={3} maxLength={ABOUT_MAX} />
          ) : (
            <input {...field} maxLength={LINE_MAX} autoComplete="off" />
          )}
        </label>
      )}
      {value.on && (
        <div className="people__own">
          <PassCard {...(signed && signed.name !== name.trim() ? renamed : face)} />
        </div>
      )}
    </div>
  );
}

const LINES = ["about", "site", "link"] as const;
type Lines = Partial<Record<(typeof LINES)[number], string>>;

/** After the connection: the card goes to the new crystal too (one signature for all crystals). Only what this screen
 * shows is signed: a card that is there, as it stands, or the draft with the field. What else waits in the draft
 * stays in it. */
export function useShowAfterConnect() {
  const qc = useQueryClient();
  return async (choice: CardChoice, crystalId: string) => {
    if (!choice.on) return;
    const own = await ownCard.queryFn();
    const here = own.crystals.find((c) => c.crystal_id === crystalId);
    if (!here) throw new Error("the crystal is not among those of the card");
    const { draft } = own;
    const signed = signedCard(own);
    const stands = isShown(own) ? own.crystals.filter((c) => c.want).map((c) => c.remote) : [];
    const rest = { where: [...new Set([...stands, here.remote])], was: draft.was ?? [] };
    const waits: Lines = {};
    let words: Lines = {};
    if (signed) {
      for (const k of LINES) {
        const typed = draft[k];
        if (typed === undefined || typed === (signed[k] ?? "")) continue;
        waits[k] = typed;
        words[k] = signed[k] ?? "";
      }
    } else {
      const { about, site, link } = ownFace(own, "");
      words = { about: choice.touched ? choice.about : (about ?? ""), site: site ?? "", link: link ?? "" };
    }
    await keepDraft({ ...words, ...rest });
    try {
      await showCard();
    } finally {
      if (Object.keys(waits).length) await keepDraft({ ...waits, ...rest });
      await qc.invalidateQueries({ queryKey: PEOPLE });
    }
  };
}
