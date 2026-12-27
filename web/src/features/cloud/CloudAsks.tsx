// «Чат просит доступ»: первое на экране «Подключения», пока чат ждёт человека. Кто просит — по адресу возврата;
// кристаллы и «Читать и писать» — выбор человека; потом код для страницы входа и чем вход кончился.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import {
  type CloudCrystal,
  type CloudSignIn,
  chatName,
  cloudAccess,
  cloudGrants,
  cloudSignIns,
  decideSignIn,
  POLL,
  usePerson,
} from "./api";
import { ChatClaims, ChatTitle, CrystalChecks } from "./parts";
import "./cloud.css";

const FRESH = 120; // с: пустить можно только свежий запрос (служба отвечает 409 too_old на старый)

/** Пустили: код показан и ждёт, пока его введут на странице входа. */
type Allowed = { id: string; host: string; since: string; code: string };
/** Чем кончился вход: права чата; null — доступа не появилось (код не ввели или он не подошёл). */
type End = { name: string; write: boolean | null };

export function CloudAsks() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const person = usePerson();
  const status = useQuery(cloudAccess); // the section «Облачные чаты» below rereads it
  const on = !!status.data?.enabled;
  const asks = useQuery({ ...cloudSignIns, enabled: !!status.data, refetchInterval: on ? POLL : false });
  const [allowed, setAllowed] = useState<Allowed | null>(null);
  const [end, setEnd] = useState<End | null>(null);
  const requests = asks.data?.requests;
  // the newest sign-in first: an older one of the same window is usually an abandoned try
  const items = on ? [...(requests ?? [])].reverse() : [];

  // the code was typed, or the request ran out: the new grant of this chat says which, and what the chat may do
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
  const first = items[0]?.id;
  const news = first ? `${first} ${allowed?.id === first ? "code" : "ask"}` : "";
  useEffect(() => {
    if (!news) return;
    setEnd(null);
    const el = box.current;
    if (!el || !mayTakeFocus(el)) return;
    el.scrollIntoView?.({ block: "start" });
    el.focus({ preventScroll: true });
  }, [news]);

  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-label={items.length ? t("cloud.waiting") : undefined}
      className={items.length || end ? "cloud-asks" : "cloud-asks cloud-asks--off"}
    >
      {/* one live region, kept mounted: a new request and the end of the sign-in are announced */}
      <div role="status">
        {items.length > 0 ? (
          <h3 className="cloud-set__name">{t("cloud.waiting")}</h3>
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
              <SignInRow
                key={r.id}
                r={r}
                crystals={asks.data?.crystals ?? []}
                person={person}
                onAllowed={setAllowed}
              />
            ),
          )}
        </ul>
      )}
    </section>
  );
}

/** A field that takes text: a mark box and a round one take none. */
const typesIn = (el: Element) =>
  el.matches('textarea, select, [contenteditable="true"]') ||
  (el instanceof HTMLInputElement && el.type !== "checkbox" && el.type !== "radio");

/** Можно ли перевести фокус сюда: человек не пишет в поле и не открыл окно или меню поверх раздела. */
function mayTakeFocus(el: HTMLElement): boolean {
  const now = document.activeElement;
  if (!now || now === document.body) return true;
  if (typesIn(now)) return false;
  const above = now.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]');
  return !above || above.contains(el);
}

/** Снятые галочки после нажатия на галочку id. */
function ticked(off: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> {
  const next = new Set(off);
  if (on) next.delete(id);
  else next.add(id);
  return next;
}

/** Человек пустил чат: код вводят на странице входа, которую чат открыл в браузере. Сам код никому не сообщают. */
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

/** Одна просьба о входе: кто это, какие кристаллы он увидит и что ему можно. */
function SignInRow({
  r,
  crystals,
  person,
  onAllowed,
}: {
  r: CloudSignIn;
  crystals: CloudCrystal[];
  person: boolean;
  onAllowed: (done: Allowed) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  // отмечены все, лишние человек снимает; помнятся снятые, поэтому кристалл, пришедший позже, тоже отмечен
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const chosen = crystals.filter((c) => !off.has(c.id)).map((c) => c.id);
  const decide = useMutation({
    mutationFn: (v: { decision: "approve" | "deny"; write: boolean }) =>
      decideSignIn(r.id, v.decision, v.write, chosen),
    onSuccess: (done) => {
      if (done.confirm)
        onAllowed({ id: r.id, host: r.redirect_host, since: r.created_at, code: done.confirm });
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["cloud-access"] }),
  });
  const busy = !person || decide.isPending;
  const stale = r.age_seconds > FRESH && !r.approved;
  return (
    <li className="cloud-item cloud-item--ask">
      <span className="cloud-item__main">
        <ChatTitle who={r} />
        <small className="muted">
          <ChatClaims who={r} />
          {t("cloud.age", { seconds: r.age_seconds })}
        </small>
      </span>
      <CrystalChecks
        crystals={crystals}
        chosen={chosen}
        disabled={busy}
        onChange={(id, on) => setOff((was) => ticked(was, id, on))}
      />
      {stale && <p className="muted">{t("cloud.too_old")}</p>}
      <span className="cloud-item__acts">
        <Button
          size="sm"
          isDisabled={busy || stale || chosen.length === 0}
          onPress={() => decide.mutate({ decision: "approve", write: true })}
        >
          {t("cloud.allow_write")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="cloud-item__read"
          isDisabled={busy || stale || chosen.length === 0}
          onPress={() => decide.mutate({ decision: "approve", write: false })}
        >
          {t("cloud.allow_read")}
        </Button>
        <IconButton
          icon="cross"
          label={t("cloud.deny")}
          isDisabled={busy}
          onPress={() => decide.mutate({ decision: "deny", write: false })}
        />
      </span>
      {decide.error && <p role="alert">{errorText(decide.error, t("cloud.offline"))}</p>}
    </li>
  );
}
