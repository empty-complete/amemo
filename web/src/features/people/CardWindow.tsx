// Окно «Визитка» (net-12): имя — из Профиля, не поле; «О себе»; «Где показать» — облачные кристаллы; одна строка
// «Визитку могут передать дальше.», остальное за «i». Ключ делается при первом «Показать»; запертый секрет просит
// «Пароль» после ответа 409 key_needed. Закрыли раньше — текст остаётся черновиком.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { Check } from "../../ui/Check";
import { InfoTip } from "../../ui/InfoTip";
import { keepDraft, type OwnCard, PEOPLE, showCard } from "./api";
import "./i18n/load";
import "./people.css";

const ABOUT_MAX = 500;

export function CardWindow({ own, name, onClose }: { own: OwnCard; name: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const clouds = own.crystals;
  const shownWhere = clouds.filter((c) => c.want).map((c) => c.remote);
  const only = clouds.length === 1 ? clouds[0] : undefined;
  const [about, setAbout] = useState(own.draft.about ?? own.card?.about ?? "");
  const [where, setWhere] = useState<string[]>(
    only ? (only.older ? [] : [only.remote]) : own.draft.where?.length ? own.draft.where : shownWhere,
  );
  const [password, setPassword] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // people-2: «Раньше вы были …» · «Да» lives in draft.was until the card is signed: the window carries it on
  const was = own.draft.was ?? [];
  const keep = () => keepDraft({ about, where, was }).catch(() => undefined);
  const close = () => {
    void keep();
    onClose();
  };
  const show = async () => {
    setBusy(true);
    setError("");
    try {
      await keepDraft({ about, where, was });
      await showCard(password !== null ? { password } : undefined);
      await qc.invalidateQueries({ queryKey: PEOPLE });
      onClose();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      if (code === "key_needed") setPassword("");
      else
        setError(
          code === "hidden_character"
            ? t("people.card.hidden")
            : code === "name_too_long"
              ? t("people.card.name_long")
              : code === "later"
                ? t("people.card.tomorrow")
                : code === "key_elsewhere"
                  ? t("people.card.elsewhere")
                  : password !== null
                    ? t("people.card.wrong_password")
                    : t("people.failed"),
        );
    } finally {
      setBusy(false);
    }
  };
  const long = about.length > ABOUT_MAX;
  return (
    <ModalOverlay isOpen onOpenChange={(o) => !o && close()} isDismissable className="modal-overlay">
      <Modal className="modal people__modal">
        <Dialog className="modal__in people__card" aria-label={t("people.card.title")}>
          <Heading slot="title">{t("people.card.title")}</Heading>
          <p className="people__cardname">{name}</p>
          <label className="people__label">
            <span>{t("people.card.about")}</span>
            <textarea
              className="fld"
              rows={4}
              aria-label={t("people.card.about")}
              placeholder={t("people.card.about_hint")}
              value={about}
              aria-invalid={long ? true : undefined}
              onChange={(e) => setAbout(e.target.value)}
            />
            <span className={long ? "people__count people__count--over" : "people__count"}>
              {about.length}/{ABOUT_MAX}
            </span>
          </label>
          {clouds.length > 1 && (
            <fieldset className="people__where">
              <legend>{t("people.card.where")}</legend>
              {clouds.map((c) => (
                <Check
                  key={c.remote}
                  className="people__check"
                  checked={where.includes(c.remote)}
                  disabled={!!c.older}
                  onChange={(on) =>
                    setWhere((w) => (on ? [...w, c.remote] : w.filter((x) => x !== c.remote)))
                  }
                >
                  {c.older ? `${c.crystal} · ${t("people.card.older")}` : c.crystal}
                </Check>
              ))}
            </fieldset>
          )}
          {only && (
            <p className="people__muted">
              {t("people.card.where")}: {only.crystal}
              {only.older && ` · ${t("people.card.older")}`}
            </p>
          )}
          <p className="people__line">
            {clouds.length ? t("people.card.line") : t("people.card.no_crystal")}
            {clouds.length > 0 && (
              <InfoTip label={t("people.card.line")}>
                {t("people.card.seen")} {t("people.card.limit")}
              </InfoTip>
            )}
          </p>
          {password !== null && (
            <label className="people__label">
              <span>{t("people.card.password")}</span>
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
          <div className="crymerge__actions">
            <Button size="sm" variant="ghost" onPress={close}>
              {t("people.card.cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              isPending={busy}
              isDisabled={!clouds.length || !where.length || long || password === ""}
              onPress={() => void show()}
            >
              {own.card && !own.card.gone ? t("people.card.done") : t("people.card.show")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
