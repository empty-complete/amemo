// Окно «Pass Card» (net-12, a20): карточка меняется, пока печатают, а номер и рисунок стоят. Имя — из Профиля,
// остальное — черновик, потом подписанные слова. Одна кнопка говорит, что будет: «Подписать», «Показать»,
// «Обновить у всех»; все кристаллы сняты — «Убрать», и окно RemoveCard спросит. Закрыли раньше — набранное ждёт
// в черновике.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { Dialog, Heading } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { InfoTip } from "../../ui/InfoTip";
import { Window } from "../../ui/Window";
import { IDENTITY } from "../settings/identity/api";
import { useProfileName } from "../settings/profile";
import { Row, Switch } from "../settings/Row";
import { looksAddress } from "./address";
import {
  keepDraft,
  OWN_CARD,
  type OwnCard,
  ownFace,
  PEOPLE,
  removeCard,
  showCard,
  signCard,
  signedCard,
} from "./api";
import { PassCard } from "./lazy";
import { cardRefusal } from "./refused";
import { ABOUT_MAX, type CardLine, isLong, LINE_MAX } from "./words";
import "../settings/i18n/load";
import "./i18n/load";
import "./pass-i18n/load";
import "./people.css";

const LINES = ["about", "site", "link"] as const;
/** The field appears after a press that needed it: the person goes on typing there. */
const focus = (el: HTMLInputElement | null) => el?.focus();

export function CardWindow({
  own,
  start,
  old,
  onClose,
  onRemove,
  onEnter,
  onConnect,
}: {
  own: OwnCard;
  /** show — opened by «Показать»: the only crystal is chosen already */
  start: "edit" | "show";
  /** the card is almost a year old: the same words are signed anew */
  old: boolean;
  onClose: () => void;
  onRemove: () => void;
  onEnter: () => void;
  onConnect: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const profile = useProfileName();
  const signed = signedCard(own);
  const standing = signed ? own.crystals.filter((c) => c.want).map((c) => c.remote) : [];
  const shown = standing.length > 0;
  // what stood when the window opened: an answer that comes meanwhile does not move the words under the hand
  const [first] = useState({
    about: own.draft.about ?? own.card?.about ?? "",
    site: own.draft.site ?? own.card?.site ?? "",
    link: own.draft.link ?? own.card?.link ?? "",
  });
  const [typed, setTyped] = useState<Partial<Record<CardLine, string>>>({});
  const words: Record<CardLine, string> = { name: profile.value, ...first, ...typed };
  const long = isLong(first.about);
  const [where, setWhere] = useState<string[]>(() => {
    const open = own.crystals.filter((c) => !c.older).map((c) => c.remote);
    const chosen = (own.draft.where ?? []).filter((w) => open.includes(w));
    // where it stands is always on: it leaves a crystal only by a switch turned off here
    if (shown) return [...new Set([...standing, ...chosen])];
    if (start === "edit") return [];
    return chosen.length || open.length !== 1 ? chosen : open;
  });
  const [touched, setTouched] = useState(false);
  // an address is judged when the person leaves its field, not at every letter
  const [left, setLeft] = useState<{ site: string; link: string }>(first);
  const [password, setPassword] = useState<string | null>(null);
  const [error, setError] = useState<ReactNode>("");
  const [busy, setBusy] = useState(false);

  const said = { about: words.about.trim(), site: words.site.trim(), link: words.link.trim() };
  const name = words.name.trim();
  const same = !!signed && name === signed.name && LINES.every((k) => said[k] === (signed[k] ?? ""));
  const renamed = !!name && name !== profile.saved;
  // «Раньше вы были» · «Да» lives in draft.was until the card is signed
  const was = own.draft.was ?? [];
  const moved = where.length !== standing.length || where.some((w) => !standing.includes(w));
  let press: "sign" | "again" | "show" | "update_all" | "remove";
  if (where.length) press = shown ? "update_all" : "show";
  else if (shown) press = "remove";
  else if (!signed) press = "sign";
  else press = start === "show" && same ? "show" : "again";
  // nothing to do yet: no crystal is chosen, or the card stands with these very words
  const done = same && !moved && !old && !was.length;
  const idle = press === "show" ? !where.length : (press === "update_all" || press === "again") && done;

  const write = (line: CardLine, value: string) => {
    setTouched(true);
    setError("");
    setTyped((before) => ({ ...before, [line]: value }));
  };
  const keep = async () => {
    if (renamed) profile.keep(name);
    // only the lines typed here: a line of the card kept as a draft would hide its change on another computer
    const lines: Partial<typeof said> = {};
    for (const k of LINES) if (typed[k] !== undefined) lines[k] = said[k];
    try {
      const draft = await keepDraft({ ...lines, where, was });
      qc.setQueryData<OwnCard>(OWN_CARD, (now) => now && { ...now, draft });
    } catch {
      // the words of the card itself stay where they were
    }
  };
  /** Away without a signature: what was typed waits. A window only looked at writes nothing. */
  const away = (next: () => void) => {
    if (touched) void keep();
    next();
  };
  const rename = async () => {
    try {
      await profile.setName(name, own.crystals.length > 0);
      return true;
    } catch (e) {
      const bad = e instanceof ApiError && e.status === 400 && e.code !== "hidden_character";
      setError(bad ? t("join.bad_name") : cardRefusal(e, t, false));
      return false;
    }
  };
  const go = async () => {
    if (press === "remove") return away(onRemove);
    setBusy(true);
    setError("");
    try {
      if (renamed && !(await rename())) return;
      await keepDraft({ ...said, where, was });
      const opener = password === null ? undefined : { password };
      qc.setQueryData(OWN_CARD, await (where.length ? showCard(opener) : signCard(opener)));
      void qc.invalidateQueries({ queryKey: PEOPLE });
      void qc.invalidateQueries({ queryKey: IDENTITY });
      onClose();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      if (code === "key_needed" && password === null) setPassword("");
      else if (code === "key_elsewhere")
        setError(
          <>
            {t("people.card.elsewhere")}{" "}
            <Button size="sm" variant="outline" onPress={() => away(onEnter)}>
              {t("people.card.enter")}
            </Button>
          </>,
        );
      else setError(cardRefusal(e, t, password !== null));
    } finally {
      setBusy(false);
    }
  };

  const field = (line: CardLine, note = "", bad = false) => {
    const common = {
      className: "fld",
      value: words[line],
      "aria-describedby": note ? `${ids}-${line}` : undefined,
      onChange: (e: { target: { value: string } }) => write(line, e.target.value),
    };
    return (
      <div className="people__field">
        <label className="people__label">
          <span>{t(`pcard.${line}`)}</span>
          {line === "about" && long ? (
            <textarea {...common} rows={4} maxLength={ABOUT_MAX} />
          ) : (
            <input
              {...common}
              maxLength={LINE_MAX}
              autoComplete={line === "name" ? "name" : "off"}
              onBlur={() => setLeft({ site: words.site, link: words.link })}
            />
          )}
        </label>
        {note && (
          <small id={`${ids}-${line}`} className={bad ? "fielderr" : "muted"}>
            {note}
          </small>
        )}
      </div>
    );
  };
  const address = (line: "site" | "link") => {
    const odd = !!said[line] && left[line] === words[line] && !looksAddress(said[line]);
    return field(line, odd ? t("people.card.not_address") : "", true);
  };

  return (
    <Window
      onOpenChange={(o) => !o && !busy && away(onClose)}
      isDismissable
      className="modal people__cardwin"
    >
      <Dialog className="modal__in">
        <Heading slot="title">{t("people.card.title")}</Heading>
        <div className="people__cardgrid">
          <div className="people__cardface">
            <PassCard {...(same ? ownFace(own, name) : { ...words, id: own.id, draft: true })} />
          </div>
          <div className="people__cardform">
            {field("name", renamed && own.crystals.length > 0 ? t("settings.name_everywhere") : "")}
            {field("about")}
            {address("site")}
            {address("link")}
            {own.crystals.length > 0 ? (
              <fieldset className="people__whom">
                <legend>
                  {t("people.card.where")}
                  <InfoTip>{t("people.card.line")}</InfoTip>
                </legend>
                {own.crystals.map((c) => (
                  <Row key={c.remote} label={c.crystal} hint={c.older ? t("people.card.older") : undefined}>
                    <Switch
                      label={c.crystal}
                      checked={where.includes(c.remote)}
                      disabled={!!c.older}
                      onChange={(on) => {
                        setTouched(true);
                        setWhere((w) => (on ? [...w, c.remote] : w.filter((x) => x !== c.remote)));
                      }}
                    />
                  </Row>
                ))}
              </fieldset>
            ) : (
              <p className="people__line people__muted">
                {t("people.card.no_crystal")}
                <Button size="sm" variant="ghost" onPress={() => away(onConnect)}>
                  {t("people.card.connect")}
                </Button>
              </p>
            )}
            {password !== null && (
              <label className="people__label">
                <span>{t("people.card.password")}</span>
                <input
                  ref={focus}
                  className="fld"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setError("");
                    setPassword(e.target.value);
                  }}
                />
              </label>
            )}
            {error && (
              <p className="fielderr" role="alert">
                {error}
              </p>
            )}
            <div className="people__acts">
              <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => away(onClose)}>
                {t("people.card.cancel")}
              </Button>
              <Button
                size="sm"
                isPending={busy}
                isDisabled={!name || idle || password === ""}
                onPress={() => void go()}
              >
                {t(`people.card.${press}`)}
              </Button>
            </div>
          </div>
        </div>
      </Dialog>
    </Window>
  );
}

/** «Убрать карточку у всех?»: the removal was signed together with the card, so mostly no password is asked. */
export function RemoveCard({
  own,
  locked,
  onClose,
}: {
  own: OwnCard;
  /** the key is saved with a password: it signs nothing by itself */
  locked: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // a server kept the card: only a removal signed with the password takes it off
  const held = own.crystals.some((c) => c.result === "held");
  // a card shown by an older amemo or on another computer has no removal signed here: the password is offered, and
  // may stay empty
  const offered = locked && !own.revocable;
  const remove = async () => {
    setBusy(true);
    setError("");
    try {
      qc.setQueryData(OWN_CARD, await removeCard(password ? { password } : undefined));
      void qc.invalidateQueries({ queryKey: PEOPLE });
      onClose();
    } catch (e) {
      // the window stays open and says why: the card is still where it was
      const code = e instanceof ApiError ? e.code : "";
      setError(cardRefusal(e, t, held || code === "wrong_password" || code === "not_own"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Window onOpenChange={(o) => !o && !busy && onClose()} isDismissable>
      <Dialog className="modal__in">
        <Heading slot="title">{t("people.card.remove_title")}</Heading>
        <p>{t("people.card.remove_line")}</p>
        {(held || offered) && (
          <label className="people__label">
            <span>{t(held ? "people.card.password" : "people.card.password_others")}</span>
            <input
              className="fld"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        {error && (
          <p className="fielderr" role="alert">
            {error}
          </p>
        )}
        <div className="people__acts">
          <Button size="sm" variant="ghost" isDisabled={busy} onPress={onClose}>
            {t("people.card.cancel")}
          </Button>
          <Button
            size="sm"
            variant="danger"
            isPending={busy}
            isDisabled={held && !password}
            onPress={() => void remove()}
          >
            {t("people.card.remove")}
          </Button>
        </div>
      </Dialog>
    </Window>
  );
}
