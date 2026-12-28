// Окно «Pass Card» (net-12, a20): карточка меняется, пока печатают, а номер и рисунок стоят. Имя — из Профиля,
// остальное — черновик, потом подписанные слова. Одна кнопка говорит, что будет: «Подписать», «Показать»,
// «Обновить у всех»; все кристаллы сняты — окно RemoveCard спросит.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { Window, WindowFoot } from "../../ui/Window";
import { DiscardText } from "../settings/DiscardText";
import { IDENTITY, type KeyState } from "../settings/identity/api";
import { useProfileName } from "../settings/profile";
import { Fault, Group, Row, Switch } from "../settings/Row";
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
import "../settings/identity/i18n/load";
import "./i18n/load";
import "./pass-i18n/load";
import "./people.css";

const LINES = ["about", "site", "link"] as const;
/** The field appears after a press that needed it: the person goes on typing there. */
const back = (el: HTMLButtonElement | null) => el?.focus();
const focus = (el: HTMLInputElement | null) => el?.focus();

export function CardWindow({
  own,
  start,
  keyState,
  old,
  onDone,
  onClose,
  onRemove,
  onEnter,
  onConnect,
}: {
  own: OwnCard;
  /** show — opened by «Показать»: the only crystal is chosen already */
  start: "edit" | "show";
  keyState?: KeyState;
  /** the card is almost a year old: the same words are signed anew */
  old: boolean;
  onDone: (message: string) => void;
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
  const [receipt, setReceipt] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [discard, setDiscard] = useState(false);
  const close = () => {
    if (confirm) setConfirm(false);
    else if (discard) setDiscard(false);
    else if (touched || password) setDiscard(true);
    else onClose();
  };
  const cannot = keyState === "no_work";
  const absent = keyState === "missing" || keyState === "absent";
  const dropping = own.crystals.filter((c) => c.want && !where.includes(c.remote));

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
    if (press === "remove" && !cannot) return away(onRemove);
    if (dropping.length && !confirm && password === null) return setConfirm(true);
    setConfirm(false);
    setBusy(true);
    setError("");
    try {
      if (renamed && !(await rename())) return;
      await keepDraft({ ...said, where, was });
      if (cannot) {
        void qc.invalidateQueries({ queryKey: PEOPLE });
        onClose();
        return;
      }
      const opener = password === null ? undefined : { password };
      const after = await (where.length ? showCard(opener) : signCard(opener));
      qc.setQueryData(OWN_CARD, after);
      void qc.invalidateQueries({ queryKey: PEOPLE });
      void qc.invalidateQueries({ queryKey: IDENTITY });
      // A server that has not answered yet still says «Ждёт связи» on the page.
      const seen = after.crystals.filter((c) => c.want && ["kept", "same", "seen"].includes(c.result ?? ""));
      const crystals = seen.map((c) => c.crystal).join(", ");
      setReceipt(crystals ? t("people.card.shown_now", { crystals }) : t("people.card.signed_now"));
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
      id: `${ids}-${line}-field`,
      value: words[line],
      "aria-describedby": note ? `${ids}-${line}` : undefined,
      onChange: (e: { target: { value: string } }) => write(line, e.target.value),
    };
    const label = t(line === "link" ? "people.card.contact" : `pcard.${line}`);
    const props = { ...common, "aria-label": label, disabled: busy, "aria-invalid": bad || undefined };
    return (
      <Row
        label={label}
        hint={note && !bad ? <span id={`${ids}-${line}`}>{note}</span> : undefined}
        fault={bad && <span id={`${ids}-${line}`}>{note}</span>}
      >
        {line === "about" && long ? (
          <textarea className="fld" {...props} rows={4} maxLength={ABOUT_MAX} />
        ) : (
          <input
            {...props}
            className="fld"
            maxLength={LINE_MAX}
            placeholder={line === "link" ? t("people.card.contact_hint") : undefined}
            autoComplete={line === "name" ? "name" : "off"}
            onBlur={() => setLeft({ site: words.site, link: words.link })}
          />
        )}
      </Row>
    );
  };
  const address = (line: "site" | "link") => {
    const odd = !!said[line] && left[line] === words[line] && !looksAddress(said[line]);
    return field(line, odd ? t("people.card.not_address") : "", odd);
  };

  const invalid = (["site", "link"] as const).some(
    (k) => typed[k] !== undefined && said[k] && !looksAddress(said[k]),
  );
  const offOnly = same && dropping.length > 0 && where.every((w) => standing.includes(w));
  if (receipt)
    return (
      <Window title={t("people.card.title")} onOpenChange={(o) => !o && onDone(receipt)}>
        <div className="people__own">
          <PassCard {...ownFace(own, name)} />
        </div>
        <WindowFoot>
          <span role="status">{receipt}</span>
          <Button size="sm" onPress={() => onDone(receipt)}>
            {t("people.card.done")}
          </Button>
        </WindowFoot>
      </Window>
    );
  const title = t(confirm ? "people.card.take_title" : "people.card.title");
  return (
    <Window title={title} busy={busy} onOpenChange={(o) => !o && close()}>
      {discard ? (
        <p>{t(password || Object.keys(typed).length ? "identity.lose_text" : "people.card.lose_choice")}</p>
      ) : confirm ? (
        <p>{t("people.card.take_one", { name: dropping.map((c) => c.crystal).join(", ") })}</p>
      ) : (
        <>
          <div className="people__own">
            <PassCard {...(same ? ownFace(own, name) : { ...words, id: own.id, draft: true })} />
          </div>
          <Group>
            {absent && (
              <Row
                label={t("identity.key")}
                info={t("people.card.why_key")}
                value={keyState === "absent" ? t("identity.absent") : undefined}
                fault={keyState === "missing" ? t("identity.missing") : undefined}
              >
                <Button size="sm" variant="outline" onPress={() => away(onEnter)}>
                  {t("people.card.enter")}
                </Button>
              </Row>
            )}
            {field("name", renamed && own.crystals.length > 0 ? t("settings.name_everywhere") : "")}
            {field("about")}
            {address("site")}
            {address("link")}
          </Group>
          {!cannot && (
            <Group title={t("people.card.where")} info={t("people.card.line")}>
              {own.crystals.map((c) => (
                <Row
                  key={c.remote}
                  long
                  label={c.crystal}
                  hint={c.older ? t("people.card.older") : undefined}
                >
                  <Switch
                    label={c.crystal}
                    checked={where.includes(c.remote)}
                    disabled={!!c.older || absent || busy}
                    onChange={(on) => {
                      setTouched(true);
                      setPassword(null);
                      setWhere((w) => (on ? [...w, c.remote] : w.filter((x) => x !== c.remote)));
                    }}
                  />
                </Row>
              ))}
              {!own.crystals.length && (
                <Row label={t("people.card.no_crystal")}>
                  <Button size="sm" variant="outline" onPress={() => away(onConnect)}>
                    {t("people.card.connect")}
                  </Button>
                </Row>
              )}
            </Group>
          )}
          {password !== null && (
            <Row label={t("people.card.password")}>
              <input
                ref={focus}
                className="fld"
                type="password"
                aria-label={t("people.card.password")}
                autoComplete="current-password"
                value={password}
                disabled={busy}
                onChange={(e) => {
                  setError("");
                  setPassword(e.target.value);
                }}
              />
            </Row>
          )}
        </>
      )}
      <WindowFoot>
        {discard ? (
          <>
            <Button size="sm" variant="outline" onPress={close} ref={back}>
              {t("nav.back")}
            </Button>
            <Button size="sm" variant="danger" onPress={onClose}>
              {t("window.close")}
            </Button>
          </>
        ) : (
          <>
            {error && <Fault role="alert">{error}</Fault>}
            <Button size="sm" variant="ghost" isDisabled={busy} onPress={close}>
              {t("people.card.cancel")}
            </Button>
            <Button
              size="sm"
              variant={confirm ? "danger" : "primary"}
              isPending={busy}
              isDisabled={!name || absent || invalid || idle || password === ""}
              onPress={() => void go()}
            >
              {cannot
                ? t("people.card.save")
                : offOnly
                  ? t("people.card.take_back")
                  : t(`people.card.${press}`)}
            </Button>
          </>
        )}
      </WindowFoot>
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
  const ids = useId();
  const [password, setPassword] = useState("");
  const [discard, ask] = useState(false);
  const close = () => (password ? ask(!discard) : onClose());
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
    <Window
      title={t("people.card.remove_title")}
      role="alertdialog"
      describedBy={discard ? undefined : `${ids}-text`}
      busy={busy}
      onOpenChange={(o) => !o && close()}
    >
      {discard && <DiscardText back={() => ask(false)} close={onClose} />}
      <div className="setdraft" hidden={discard}>
        <p id={`${ids}-text`}>{t("people.card.remove_line")}</p>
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
        <WindowFoot>
          <Button size="sm" variant="ghost" isDisabled={busy} onPress={close}>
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
        </WindowFoot>
      </div>
    </Window>
  );
}
