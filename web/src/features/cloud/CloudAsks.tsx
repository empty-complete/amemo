// «Claude просит доступ»: первое на экране «Подключения», пока приложение ждёт человека. Кто просит — по адресу
// возврата. «Посмотреть» открывает окно: в каких кристаллах приложение читает и в каких пишет. Права стоят в нём до
// нажатия, и выдаётся то, что стоит. Потом код для страницы входа и чем вход кончился.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { Window, WindowFoot } from "../../ui/Window";
import { RightsList } from "../rights/RightsList";
import { type Choice, chosen, type Rights } from "../rights/rights";
import {
  allowSignIn,
  type CloudSignIn,
  chatName,
  cloudAccess,
  cloudGrants,
  cloudSignIns,
  POLL,
  refuseSignIn,
  usePerson,
} from "./api";
import { ChatLine, ChatTitle } from "./parts";
import "./i18n/load";
import "./cloud.css";

const FRESH = 120; // с: пустить можно только свежий запрос (служба отвечает 409 too_old на старый)
const tooOld = (r: CloudSignIn) => r.age_seconds > FRESH && !r.approved;

/** Пустили: код показан и ждёт, пока его введут на странице входа. */
type Allowed = { id: string; host: string; since: string; code: string };
/** Чем кончился вход: права приложения; null — доступа не появилось (код не ввели или он не подошёл). */
type End = { name: string; write: boolean | null };

export function CloudAsks() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const person = usePerson();
  const status = useQuery(cloudAccess); // the section «Облачные чаты» below rereads it
  const on = !!status.data?.enabled;
  const asks = useQuery({ ...cloudSignIns, enabled: !!status.data, refetchInterval: on ? POLL : false });
  const [looking, setLooking] = useState<string | null>(null);
  const [allowed, setAllowed] = useState<Allowed | null>(null);
  const [end, setEnd] = useState<End | null>(null);
  const requests = asks.data?.requests;
  // the newest sign-in first: an older one of the same window is usually an abandoned try
  const items = on ? [...(requests ?? [])].reverse() : [];
  // the window goes with its request: decided, given up or run out
  const asking = items.find((r) => r.id === looking && r.id !== allowed?.id);

  // the code was typed, or the request ran out: the new grant of this app says which, and what the app may do
  const gone = !!allowed && !!requests && !requests.some((r) => r.id === allowed.id);
  useEffect(() => {
    if (!gone || !allowed) return;
    let live = true;
    client.fetchQuery({ ...cloudGrants, staleTime: 0 }).then(
      (grants) => {
        if (!live) return;
        const made = grants.find(
          (g) => g.redirect_host === allowed.host && Date.parse(g.created_at) >= Date.parse(allowed.since),
        );
        setEnd({ name: chatName(allowed.host), write: made ? made.write : null });
        setAllowed(null);
        void client.invalidateQueries({ queryKey: cloudAccess.queryKey, exact: true });
        void client.invalidateQueries({ queryKey: ["connections"] });
      },
      () => {
        if (live) setAllowed(null); // no answer: the list «Доступ выдан» below will tell
      },
    );
    return () => {
      live = false;
    };
  }, [gone, allowed, client]);

  // a new request, or its code, comes into view and takes the focus, unless the person is busy elsewhere
  const box = useRef<HTMLElement>(null);
  const newest = items[0];
  const news = newest ? `${newest.id} ${allowed?.id === newest.id ? "code" : "ask"}` : "";
  useEffect(() => {
    if (!news) return;
    setEnd(null);
    const el = box.current;
    if (!el || !mayTakeFocus(el)) return;
    el.scrollIntoView?.({ block: "start" });
    el.focus({ preventScroll: true });
  }, [news]);

  const said = newest && t("cloud.asks", { name: chatName(newest.redirect_host) });
  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-label={said}
      className={items.length || end ? "cloud-asks" : "cloud-asks cloud-asks--off"}
    >
      {/* one live region, kept mounted: a new request and the end of the sign-in are announced */}
      <div role="status">
        {said ? (
          <span className="sr-only">{said}</span>
        ) : (
          end && (
            <p className={end.write === null ? "cloud-set__state" : "cloud-set__state cloud-set__state--on"}>
              <Icon name={end.write === null ? "warn" : "check"} />
              {end.write === null
                ? t("cloud.not_finished")
                : t(end.write ? "cloud.done_write" : "cloud.done_read", { name: end.name })}
            </p>
          )
        )}
      </div>
      {items.length > 0 && (
        <ul className="cloud-list">
          {items.map((r) =>
            allowed?.id === r.id ? (
              <CodeRow key={r.id} r={r} code={allowed.code} />
            ) : (
              <SignInRow key={r.id} r={r} person={person} onLook={() => setLooking(r.id)} />
            ),
          )}
        </ul>
      )}
      <Leaving>
        {asking && asks.data && (
          <SignInWindow
            key={asking.id}
            r={asking}
            rights={asks.data.rights}
            person={person}
            onAllowed={setAllowed}
            onClose={() => setLooking(null)}
          />
        )}
      </Leaving>
    </section>
  );
}

/** A field that takes text: a mark box and a round one take none. */
const typesIn = (el: Element) =>
  el.matches('textarea, select, [contenteditable="true"]') ||
  (el instanceof HTMLInputElement && el.type !== "checkbox" && el.type !== "radio");

/** Можно ли перевести фокус сюда: человек не пишет в поле и не открыл окно или меню поверх раздела. Окно, которое
 * закрывается (inert), фокуса больше не держит. */
function mayTakeFocus(el: HTMLElement): boolean {
  const now = document.activeElement;
  if (!now || now === document.body || now.closest("[inert]")) return true;
  if (typesIn(now)) return false;
  const above = now.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]');
  return !above || above.contains(el);
}

/** «Отказать»: просьба уходит с экрана сразу. */
function useRefuse(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => refuseSignIn(id),
    onSuccess: () =>
      client.setQueryData(
        cloudSignIns.queryKey,
        (was) => was && { ...was, requests: was.requests.filter((r) => r.id !== id) },
      ),
    onSettled: () => client.invalidateQueries({ queryKey: ["cloud-access"] }),
  });
}

/** Человек пустил приложение: код вводят на странице входа, которую оно открыло в браузере. Сам код никому не
 * сообщают. */
function CodeRow({ r, code }: { r: CloudSignIn; code: string }) {
  const { t } = useTranslation();
  return (
    <li className="cloud-item cloud-item--ask">
      <span className="cloud-item__main">
        <ChatTitle who={r} />
        <span>{t("cloud.type_code")}</span>
      </span>
      <strong className="cloud-item__code">
        <span className="sr-only">{t("cloud.code_label")}: </span>
        {code}
      </strong>
      <p className="cloud-item__warn cloud-item__secret">{t("cloud.never_share")}</p>
    </li>
  );
}

/** Одна просьба о входе: кто это и «Посмотреть». Старую уже не пустить, от неё можно только отказаться. */
function SignInRow({ r, person, onLook }: { r: CloudSignIn; person: boolean; onLook: () => void }) {
  const { t } = useTranslation();
  const refuse = useRefuse(r.id);
  const stale = tooOld(r);
  const name = chatName(r.redirect_host);
  return (
    <li className="cloud-item">
      <span className="cloud-item__main">
        <span className="cloud-item__title">
          {!r.known && <Icon name="warn" />}
          {t("cloud.asks", { name })}
        </span>
        <small className="muted">
          {stale ? (
            t("cloud.too_old")
          ) : (
            <ChatLine who={r} host rest={[t("cloud.age", { seconds: r.age_seconds })]} />
          )}
        </small>
      </span>
      {stale ? (
        <IconButton
          icon="cross"
          label={t("cloud.deny")}
          isDisabled={!person || refuse.isPending}
          onPress={() => refuse.mutate()}
        />
      ) : (
        <Button size="sm" isDisabled={!person} aria-label={`${t("cloud.look")}: ${name}`} onPress={onLook}>
          {t("cloud.look")}
        </Button>
      )}
      {refuse.error && (
        <p className="cloud-item__wide" role="alert">
          {errorText(refuse.error, t("cloud.offline"))}
        </p>
      )}
    </li>
  );
}

/** «Доступ для Claude»: права, с которыми приложение войдёт. Выбирать ничего не нужно: Enter пускает с теми, что
 * стоят. × закрывает без ответа, просьба остаётся в списке. */
function SignInWindow({
  r,
  rights,
  person,
  onAllowed,
  onClose,
}: {
  r: CloudSignIn;
  rights: Rights;
  person: boolean;
  onAllowed: (done: Allowed) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  // помнится выбор, а не список: кристалл, пришедший позже, встаёт в свою группу
  const [choices, setChoices] = useState<Choice[]>([]);
  const draft = choices.reduce(chosen, rights);
  const refuse = useRefuse(r.id);
  const allow = useMutation({
    mutationFn: () => allowSignIn(r.id, draft),
    onSuccess: (done) => {
      if (done.confirm)
        onAllowed({ id: r.id, host: r.redirect_host, since: r.created_at, code: done.confirm });
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["cloud-access"] }),
  });
  const busy = allow.isPending || refuse.isPending;
  const stale = tooOld(r);
  const nothing = draft.crystals.every((c) => c.effective === "deny");
  const error = allow.error ?? refuse.error;
  return (
    <Window
      title={t("cloud.access_for", { name: chatName(r.redirect_host) })}
      busy={busy}
      onOpenChange={(open) => !open && onClose()}
    >
      <p>
        <ChatLine who={r} host />
      </p>
      <div className="rights-window">
        <RightsList draft={draft} onChoose={(choice) => setChoices((was) => [...was, choice])} />
      </div>
      {error ? (
        <p className="fielderr" role="alert">
          {errorText(error, t("cloud.offline"))}
        </p>
      ) : (
        stale && <p role="status">{t("cloud.too_old")}</p>
      )}
      <WindowFoot>
        <Button
          variant="ghost"
          isPending={refuse.isPending}
          isDisabled={!person || allow.isPending}
          onPress={() => refuse.mutate()}
        >
          {t("cloud.deny")}
        </Button>
        <Button
          autoFocus
          isPending={allow.isPending}
          isDisabled={!person || stale || nothing || refuse.isPending}
          onPress={() => allow.mutate()}
        >
          {t("cloud.allow")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
