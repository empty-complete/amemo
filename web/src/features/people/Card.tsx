// Профиль, строка «Визитка» (net-12): «не показана» · «Показать»; показана — кристаллы с состояниями · «Изменить» ·
// «Убрать»; имя в Профиле и в визитке разное — «Имя изменилось» · «Обновить». «Убрать» спрашивает одну строку и
// пароля не просит.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { type OwnCard, ownCard, PEOPLE, removeCard } from "./api";
import { CardWindow } from "./CardWindow";
import "./i18n/load";
import "./people.css";

/** «Лаборатория, Кухня · ждёт связи»: the crystals where the card is to be shown, each with its state. */
function where(own: OwnCard, t: (k: string) => string): string {
  const word: Record<string, string> = {
    wait: "people.card.id_waits",
    other: "people.card.other_id",
    old: "people.card.old",
    removed: "people.card.by_admin",
  };
  return own.crystals
    .filter((c) => c.want)
    .map((c) => {
      const state = c.result === null ? "people.card.waits" : word[c.result];
      return state ? `${c.crystal} · ${t(state)}` : c.crystal;
    })
    .join(", ");
}

export default function Card({ name }: { name: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const own = useQuery(ownCard);
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!own.data) return null;
  const shown = !!own.data.card && !own.data.card.gone && own.data.crystals.some((c) => c.want);
  const remove = async () => {
    setBusy(true);
    try {
      await removeCard();
      await qc.invalidateQueries({ queryKey: PEOPLE });
      setAsking(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="people__cardrow">
      {shown ? (
        <>
          <span className="people__where">{where(own.data, t)}</span>
          {own.data.name_changed && <span className="people__muted">{t("people.card.name_changed")}</span>}
          <Button size="sm" variant="ghost" onPress={() => setEditing(true)}>
            {own.data.name_changed ? t("people.card.update") : t("people.card.edit")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => setAsking(true)}>
            {t("people.card.remove")}
          </Button>
        </>
      ) : (
        <>
          <span className="people__muted">{t("people.card.not_shown")}</span>
          <Button size="sm" variant="outline" onPress={() => setEditing(true)}>
            {t("people.card.show")}
          </Button>
        </>
      )}
      {editing && <CardWindow own={own.data} name={name} onClose={() => setEditing(false)} />}
      <ModalOverlay
        isOpen={asking}
        onOpenChange={(o) => !o && !busy && setAsking(false)}
        isDismissable
        className="modal-overlay"
      >
        <Modal className="modal">
          <Dialog className="modal__in">
            <Heading slot="title">{t("people.card.remove_title")}</Heading>
            <p>{t("people.card.remove_line")}</p>
            <div className="crymerge__actions">
              <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => setAsking(false)}>
                {t("people.card.cancel")}
              </Button>
              <Button size="sm" variant="danger" isPending={busy} onPress={() => void remove()}>
                {t("people.card.remove")}
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </span>
  );
}
