// Профиль, строка «Визитка» (net-12): «не показана» · «Показать»; показана — кристаллы с состояниями · «Изменить» ·
// «Убрать»; имя в Профиле и в визитке разное — «Имя изменилось» · «Обновить». «Убрать» спрашивает одну строку: отзыв
// подписан вместе с визиткой. Подписанного нет, а ключ заперт — поле пароля; пустое — визитку уберёт только сервер.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import {
  denyClaims,
  keepDraft,
  notBefore,
  type OwnCard,
  ownCard,
  PEOPLE,
  removeCard,
  removeFormer,
  shortId,
} from "./api";
import { CardWindow } from "./CardWindow";
import "./i18n/load";
import "./people.css";

const EnterKey = lazy(async () => {
  await import("../settings/identity/i18n/load");
  return { default: (await import("../settings/identity/EnterKey")).EnterKey };
});

const IDENTITY = {
  queryKey: ["identity"],
  queryFn: async () => data(await api.GET("/identity")),
  retry: false,
};

/** «Это я» (net-13): «Ввести ключ» with the key of the id others name as theirs. */
function EnterYours({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const me = useQuery(IDENTITY);
  if (!me.data) return null;
  return (
    <Suspense fallback={null}>
      <EnterKey
        personal={me.data.personal ?? 0}
        hasKey={!!me.data.shown}
        onClose={onClose}
        onDone={() => {
          void qc.invalidateQueries({ queryKey: ["identity"] });
          void qc.invalidateQueries({ queryKey: PEOPLE });
          onClose();
        }}
      />
    </Suspense>
  );
}

/** «Лаборатория, Кухня · ждёт связи»: the crystals where the card is to be shown, each with its state. */
function where(own: OwnCard, t: (k: string) => string): string {
  const word: Record<string, string> = {
    wait: "people.card.id_waits",
    other: "people.card.other_id",
    old: "people.card.old",
    removed: "people.card.by_admin",
    later: "people.card.tomorrow",
    bad: "people.card.tomorrow",
  };
  return own.crystals
    .filter((c) => c.want)
    .map((c) => {
      const state = c.result === null ? "people.card.waits" : word[c.result];
      return state ? `${c.crystal} · ${t(state)}` : c.crystal;
    })
    .join(", ");
}

/** A crystal whose server has not removed a card yet (no connection): «Убрать» goes there again. */
const leaving = (c: OwnCard["crystals"][number]) =>
  !c.want && (c.result === "remove" || c.result === "unshow");

const WAIT_EVERY = 10_000; // ms: something waits for connection, the exchange may have carried it meanwhile
const waits = (own?: OwnCard) => !!own?.crystals.some((c) => leaving(c) || (c.want && c.result === null));

export default function Card({ name }: { name: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const own = useQuery({
    ...ownCard,
    refetchInterval: (query) => (waits(query.state.data) ? WAIT_EVERY : false),
  });
  const me = useQuery(IDENTITY);
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  // «Это я»: the old key of this person is entered here, as in «Ввести ключ» of the Profile
  const [entering, setEntering] = useState(false);
  // people-7: «Это не я» signs a new card: a key saved with a password asks for it here, as the card window does
  const [denyPass, setDenyPass] = useState<string | null>(null);
  const [denyError, setDenyError] = useState("");
  const [removePass, setRemovePass] = useState("");
  const [dropping, setDropping] = useState("");
  const [kept, setKept] = useState(""); // the connection whose old card did not go
  if (!own.data) return null;
  const shown = !!own.data.card && !own.data.card.gone && own.data.crystals.some((c) => c.want);
  // repairs-net-4: a server kept the card (another member of it presented the id first): only a revocation signed
  // with the password removes it
  const held = own.data.crystals.some((c) => c.result === "held");
  // a key saved with a password signs nothing by itself. The removal is signed when the card is shown; a card shown
  // by an older amemo or on another computer has none here: the password is offered, and may stay empty
  const unsigned = me.data?.key?.state === "locked" && !own.data.revocable;
  // «Убрать» of the card takes it off everywhere. A crystal that goes alone has its own «Убрать», which leaves the
  // card shown in the others and needs no key: an old card, an unticked crystal, a removal still on its way
  const left = own.data.crystals.filter((c) => !shown && leaving(c) && c.result === "remove");
  const alone = own.data.crystals.filter((c) => (c.former || leaving(c)) && !left.includes(c));
  const remove = async () => {
    setBusy(true);
    setFailed("");
    try {
      await removeCard(removePass ? { password: removePass } : undefined);
      await qc.invalidateQueries({ queryKey: PEOPLE });
      setAsking(false);
      setRemovePass("");
    } catch (e) {
      // the window stays open and says why: the card is still where it was
      const code = e instanceof ApiError ? e.code : "";
      setFailed(
        code === "later"
          ? t("people.card.tomorrow")
          : held || code === "wrong_password" || code === "not_own"
            ? t("people.card.wrong_password")
            : t("people.failed"),
      );
    } finally {
      setBusy(false);
    }
  };
  const refresh = () => qc.invalidateQueries({ queryKey: PEOPLE });
  const drop = async (remote: string) => {
    setDropping(remote);
    setKept("");
    let stays = true;
    try {
      const after = await removeFormer(remote);
      stays = after.crystals.some((c) => c.remote === remote && c.former && !leaving(c));
    } catch {
      // it stays, and the row says so
    }
    await refresh();
    if (stays) setKept(remote);
    setDropping("");
  };
  const deny = async () => {
    setDenyError("");
    try {
      await denyClaims(denyPass !== null ? { password: denyPass } : undefined);
      setDenyPass(null);
      await refresh();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      if (code === "key_needed" && denyPass === null) setDenyPass("");
      else setDenyError(denyPass !== null ? t("people.card.wrong_password") : t("people.failed"));
    }
  };
  const was = own.data.draft.was ?? [];
  // a former id entered by its key is proven by both cards: nobody has to look for the new id on a site
  const claimed = was.filter((id) => !own.data?.proven?.includes(id));
  return (
    <span className="people__cardrow">
      {entering && <EnterYours onClose={() => setEntering(false)} />}
      {own.data.before?.map((b) => (
        <span key={b.id} className="people__claim">
          <span>{t("people.card.were", { name: b.name ?? name, id: shortId(b.id) })}</span>
          <Button
            size="sm"
            variant="ghost"
            onPress={() =>
              void keepDraft({
                about: own.data?.draft.about ?? own.data?.card?.about ?? "",
                where: own.data?.draft.where ?? [],
                was: [...was, b.id].slice(-3),
              }).then(refresh)
            }
          >
            {t("people.card.yes")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => void notBefore(b.id).then(refresh)}>
            {t("people.card.no")}
          </Button>
        </span>
      ))}
      {claimed.length > 0 && <span className="people__muted">{t("people.card.put_id")}</span>}
      {(own.data.claims ?? 0) > 0 && (
        <span className="people__claim">
          <span>{t("people.card.claims", { count: own.data.claims })}</span>
          {shown && (
            <>
              {denyPass !== null && (
                <input
                  className="fld"
                  type="password"
                  autoComplete="current-password"
                  aria-label={t("people.card.password")}
                  value={denyPass}
                  onChange={(e) => setDenyPass(e.target.value)}
                />
              )}
              <Button size="sm" variant="ghost" isDisabled={denyPass === ""} onPress={() => void deny()}>
                {t("people.card.not_me")}
              </Button>
              {denyError && (
                <span className="fielderr" role="alert">
                  {denyError}
                </span>
              )}
            </>
          )}
          <Button size="sm" variant="ghost" onPress={() => setEntering(true)}>
            {t("people.card.me")}
          </Button>
        </span>
      )}
      {alone.map((c) => (
        <span key={c.remote} className="people__claim">
          <span className="people__muted">
            {leaving(c)
              ? `${t("people.card.remove")}: ${c.crystal} · ${t("people.card.waits")}`
              : `${c.crystal} · ${t("people.card.old")}`}
          </span>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`${t("people.card.remove")}: ${c.crystal}`}
            isPending={dropping === c.remote}
            onPress={() => void drop(c.remote)}
          >
            {t("people.card.remove")}
          </Button>
          {kept === c.remote && (
            <span className="fielderr" role="alert">
              {t("people.failed")}
            </span>
          )}
        </span>
      ))}
      {left.length > 0 && (
        <span className="people__muted">
          {t("people.card.remove")}: {left.map((c) => c.crystal).join(", ")} · {t("people.card.waits")}
        </span>
      )}
      {shown ? (
        <>
          <span className="people__where">{where(own.data, t)}</span>
          {own.data.name_changed && <span className="people__muted">{t("people.card.name_changed")}</span>}
          <Button size="sm" variant="ghost" onPress={() => setEditing(true)}>
            {own.data.name_changed ? t("people.card.update") : t("people.card.edit")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              setFailed("");
              setRemovePass("");
              setAsking(true);
            }}
          >
            {t("people.card.remove")}
          </Button>
        </>
      ) : (
        <>
          {(held || !own.data.crystals.some(leaving)) && (
            <span className="people__muted">{held ? t("people.card.held") : t("people.card.not_shown")}</span>
          )}
          {(held || left.length > 0) && (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                setFailed("");
                setRemovePass("");
                setAsking(true);
              }}
            >
              {t("people.card.remove")}
            </Button>
          )}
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
            {(held || unsigned) && (
              <label className="people__label">
                <span>{t(held ? "people.card.password" : "people.card.password_others")}</span>
                <input
                  className="fld"
                  type="password"
                  autoComplete="current-password"
                  value={removePass}
                  onChange={(e) => setRemovePass(e.target.value)}
                />
              </label>
            )}
            {failed && (
              <p className="fielderr" role="alert">
                {failed}
              </p>
            )}
            <div className="crymerge__actions">
              <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => setAsking(false)}>
                {t("people.card.cancel")}
              </Button>
              <Button
                size="sm"
                variant="danger"
                isPending={busy}
                isDisabled={held && !removePass}
                onPress={() => void remove()}
              >
                {t("people.card.remove")}
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </span>
  );
}
