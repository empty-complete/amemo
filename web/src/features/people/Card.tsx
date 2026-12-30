// Профиль, своя Pass Card (net-12, a20): сама карточка, под ней строка «Pass Card» — кто её видит, «Изменить» и, пока
// её никому не показали, «Показать»; без подписи — «Подписать». Строки ниже стоят, только пока верны: год карточки,
// другое имя в Профиле, «Раньше вы были», «Кто-то назвался вами», уход и старая карточка в одном из кристаллов.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { lazy, type ReactNode, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { IDENTITY } from "../settings/identity/api";
import { EnterKey } from "../settings/identity/lazy";
import { Fault, Group, Row } from "../settings/Row";
import { ConnectDialog } from "../team/lazy";
import {
  denyClaims,
  isShown,
  keepDraft,
  notBefore,
  type OwnCard,
  ownCard,
  ownFace,
  PEOPLE,
  removeFormer,
  shortId,
  signedCard,
} from "./api";
import { CardPlace, PassCard } from "./lazy";
import { cardRefusal } from "./refused";
import "./i18n/load";
import "./people.css";

const windows = () => import("./CardWindow");
const CardWindow = lazy(() => windows().then((m) => ({ default: m.CardWindow })));
const RemoveCard = lazy(() => windows().then((m) => ({ default: m.RemoveCard })));

const identity = {
  queryKey: IDENTITY,
  queryFn: async () => data(await api.GET("/identity")),
  retry: false,
};

type Place = OwnCard["crystals"][number];
/** What a server answered about the card; anything else — it lies there and is seen. */
const STATES: Record<string, string> = {
  wait: "id_waits",
  other: "other_id",
  old: "old",
  removed: "by_admin",
  later: "later",
  bad: "later",
};
/** «Видят: Лаборатория, Кухня», «Ждёт связи: Наука»: the crystals of the card, a line for each state. */
function places(own: OwnCard, t: TFunction): string[] {
  const groups = new Map<string, string[]>();
  for (const c of own.crystals) {
    if (!c.want) continue;
    const state = c.result === null ? "waits" : (STATES[c.result] ?? "seen_in");
    groups.set(state, [...(groups.get(state) ?? []), c.crystal]);
  }
  return [...groups].map(([state, names]) => t(`people.card.${state}`, { crystals: names.join(", ") }));
}

/** A crystal whose server has not removed a card yet (no connection): «Убрать» goes there again. */
const leaving = (c: Place) => !c.want && (c.result === "remove" || c.result === "unshow");

const WAIT_EVERY = 10_000; // ms: something waits for connection, the exchange may have carried it meanwhile
const waits = (own?: OwnCard) => !!own?.crystals.some((c) => leaving(c) || (c.want && c.result === null));

/** Others take a card for a year; it is signed anew with the same words in the last 30 days (people.RENEW). */
const YEAR = 365;
const RENEW = 30;
const ageOf = (at?: string | null) => (at ? (Date.now() - Date.parse(at)) / 86_400_000 : 0);

/** «Старая карточка: Кухня» · «Убрать»: this one crystal only. The card shown in the others stays, no key signs it. */
function Alone({ place }: { place: Place }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState(false); // the old card did not go
  const drop = async () => {
    setBusy(true);
    setKept(false);
    let stays = true;
    try {
      const after = await removeFormer(place.remote);
      stays = after.crystals.some((c) => c.remote === place.remote && c.former && !leaving(c));
    } catch {
      // it stays, and the row says so
    }
    await qc.invalidateQueries({ queryKey: PEOPLE });
    setKept(stays);
    setBusy(false);
  };
  return (
    <Row
      long
      label={t(leaving(place) ? "people.card.leaves" : "people.card.old", { crystals: place.crystal })}
    >
      <Button
        size="sm"
        variant="outline"
        aria-label={`${t("people.card.remove")}: ${place.crystal}`}
        isPending={busy}
        onPress={() => void drop()}
      >
        {t("people.card.remove")}
      </Button>
      {kept && <Fault role="alert">{t("people.failed")}</Fault>}
    </Row>
  );
}

/** «Кто-то назвался вами» (net-13): «Не я» signs the shown card anew; a key saved with a password asks for it here. */
function Claims({ shown, onMe }: { shown: boolean; onMe: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [password, setPassword] = useState<string | null>(null);
  const [error, setError] = useState("");
  const deny = async () => {
    setError("");
    try {
      await denyClaims(password === null ? undefined : { password });
      await qc.invalidateQueries({ queryKey: PEOPLE });
    } catch (e) {
      if (e instanceof ApiError && e.code === "key_needed" && password === null) setPassword("");
      else setError(cardRefusal(e, t, password !== null));
    }
  };
  return (
    <Row long label={t("people.card.claims")}>
      {password !== null && (
        <input
          className="fld"
          type="password"
          autoComplete="current-password"
          aria-label={t("people.card.password")}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      )}
      <Button size="sm" variant="outline" onPress={onMe}>
        {t("people.card.me")}
      </Button>
      {shown && (
        <Button size="sm" variant="outline" isDisabled={password === ""} onPress={() => void deny()}>
          {t("people.card.not_me")}
        </Button>
      )}
      {error && (
        <span className="fielderr" role="alert">
          {error}
        </span>
      )}
    </Row>
  );
}

export default function Card({
  name,
  children,
}: {
  name: string;
  children?: (edit: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const card = useQuery({
    ...ownCard,
    refetchInterval: (query) => (waits(query.state.data) ? WAIT_EVERY : false),
  });
  const me = useQuery(identity);
  const [open, setOpen] = useState<null | "edit" | "show" | "remove" | "enter" | "connect">(null);
  const [receipt, setReceipt] = useState("");
  const own = card.data;
  if (!own)
    return card.isPending ? (
      <div className="people__own">
        <CardPlace />
      </div>
    ) : (
      <Group>
        <Row label={t("people.card.title")} fault={t("people.failed")}>
          <Button size="sm" variant="outline" onPress={() => void card.refetch()}>
            {t("region.retry")}
          </Button>
        </Row>
        {children?.(() => void card.refetch())}
      </Group>
    );

  const close = () => setOpen(null);
  const refresh = () => qc.invalidateQueries({ queryKey: PEOPLE });
  const state = me.data?.key?.state;
  const signed = signedCard(own);
  const shown = isShown(own);
  // repairs-net-4: a server kept the card (another member of it presented the id first): only a revocation signed
  // with the password removes it
  const held = own.crystals.some((c) => c.result === "held");
  // «Убрать» of the card takes it off everywhere; a crystal that goes alone has its own (Alone)
  const left = own.crystals.filter((c) => !shown && leaving(c) && c.result === "remove");
  const alone = own.crystals.filter((c) => (c.former || leaving(c)) && !left.includes(c));
  const age = shown ? ageOf(signed?.at) : 0;
  const old = age > YEAR - RENEW;
  const was = own.draft.was ?? [];
  // a former id entered by its key is proven by both cards: nobody has to look for the new id on a site
  const claimed = was.filter((id) => !own.proven?.includes(id));
  const value = shown ? places(own, t) : [t(signed ? "people.card.only_you" : "people.card.unsigned")];
  /** «Да»: the former id waits in the draft, and the window opens: the card says it only after a signature. */
  const yes = async (id: string) => {
    await keepDraft({ where: own.draft.where ?? [], was: [...was, id].slice(-3) });
    await refresh();
    if (state !== "no_work") setOpen("edit");
  };

  return (
    <>
      <div className="people__own">
        <PassCard {...ownFace(own, name)} />
      </div>
      <Group>
        {old && (
          <Row
            long
            label={t(age < YEAR ? "people.card.year_soon" : "people.card.year")}
            tone="warning"
            info={t("people.card.year_tip")}
          >
            <Button size="sm" variant="outline" onPress={() => setOpen("edit")}>
              {t("people.card.renew")}
            </Button>
          </Row>
        )}
        {signed && own.name_changed && (
          <Row long label={t("people.card.name_changed")}>
            <Button size="sm" variant="outline" onPress={() => setOpen("edit")}>
              {t("people.card.update")}
            </Button>
          </Row>
        )}
        {(own.claims ?? 0) > 0 && <Claims shown={shown} onMe={() => setOpen("enter")} />}
        {own.before?.map((b) => (
          <Row key={b.id} long label={t("people.card.were", { name: b.name ?? name, id: shortId(b.id) })}>
            <Button size="sm" variant="outline" onPress={() => void yes(b.id)}>
              {t("people.card.yes")}
            </Button>
            <Button size="sm" variant="outline" onPress={() => void notBefore(b.id).then(refresh)}>
              {t("people.card.no")}
            </Button>
          </Row>
        ))}
        {claimed.length > 0 && <Row label={t("people.card.put_id")} />}
        {held && (
          <Row long label={t("people.card.held")} tone="warning" info={t("people.card.held_tip")}>
            <Button size="sm" variant="outline" onPress={() => setOpen("remove")}>
              {t("people.card.remove")}
            </Button>
          </Row>
        )}
        {left.length > 0 && !held && (
          <Row long label={t("people.card.leaves", { crystals: left.map((c) => c.crystal).join(", ") })}>
            <Button size="sm" variant="outline" onPress={() => setOpen("remove")}>
              {t("people.card.remove")}
            </Button>
          </Row>
        )}
        {alone.map((c) => (
          <Alone key={c.remote} place={c} />
        ))}
        {(!children || (state && state !== "none")) && (
          <Row
            label={t("people.card.title")}
            info={t("people.card.tip")}
            hint={!open && signed && receipt}
            value={value.map((line) => (
              <span key={line} className="people__place" data-part>
                {line}
              </span>
            ))}
          >
            {signed ? (
              <Button size="sm" variant="outline" onPress={() => setOpen("edit")}>
                <Icon name="pencil" />
                {t("people.card.edit")}
              </Button>
            ) : (
              <Button size="sm" variant="outline" onPress={() => setOpen("edit")}>
                {t(state === "no_work" ? "people.card.edit" : "people.card.sign")}
              </Button>
            )}
            {shown && (
              <Button size="sm" variant="outline" onPress={() => setOpen("remove")}>
                {t("people.card.take_back")}
              </Button>
            )}
            {signed && !shown && own.crystals.some((c) => !c.older) && (
              <Button size="sm" variant="outline" onPress={() => setOpen("show")}>
                {t("people.card.show")}
              </Button>
            )}
          </Row>
        )}
        {children?.(() => setOpen("edit"))}
      </Group>
      <Suspense fallback={null}>
        <Leaving>
          {/* enter: the key is on another computer; its window is the one of the row below */}
          {open === "edit" || open === "show" ? (
            <CardWindow
              own={own}
              keyState={state}
              start={open}
              old={old}
              onDone={(message) => {
                setReceipt(message);
                close();
              }}
              onClose={close}
              onRemove={() => setOpen("remove")}
              onEnter={() => setOpen("enter")}
              onConnect={() => setOpen("connect")}
            />
          ) : open === "remove" ? (
            <RemoveCard own={own} locked={state === "locked"} onClose={close} />
          ) : open === "enter" && me.data ? (
            <EnterKey
              personal={me.data.personal ?? 0}
              hasKey={!!me.data.shown}
              unsaved={state === "open"}
              onClose={close}
              onDone={() => {
                void qc.invalidateQueries({ queryKey: IDENTITY });
                void refresh();
                close();
              }}
            />
          ) : (
            open === "connect" && <ConnectDialog onClose={close} />
          )}
        </Leaving>
      </Suspense>
    </>
  );
}
