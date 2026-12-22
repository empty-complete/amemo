// «Настройки → Облачные чаты»: доступ из облачных чатов (Claude, ChatGPT) к amemo на этом компьютере.
// Выключено по умолчанию; включает, задаёт адрес и пускает чат только человек. Позже раздел войдёт в экран
// «Подключения» (feat/connections): там строка «Облачные чаты» берёт состояние из того же GET /cloud-access.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { useRowsFollowCloud } from "../connections/connections";
import { Switch } from "../settings/Row";
import {
  type CloudAccess,
  type CloudCrystal,
  type CloudGrant,
  type CloudSignIn,
  checkCloud,
  cloudAccess,
  cloudGrants,
  cloudSignIns,
  decideSignIn,
  detailKey,
  openCloudWindow,
  revokeGrant,
  setCloudAddress,
  startCloud,
  stopCloud,
} from "./api";
import { LinkFallback, useOpenLink } from "./OpenLink";
import "./cloud.css";

const POLL = 3000; // мс: новый вход из чата появляется сам, пока раздел открыт и доступ включён

export function CloudSection() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const session = useQuery(q.session());
  const person = !!session.data?.agent.startsWith("person:") && session.data?.can_write !== false;
  const status = useQuery({
    ...cloudAccess,
    // while access is on the section keeps rereading it: a lost address or a new grant shows without reopening
    // (recheck N2)
    refetchInterval: (query) => (query.state.data?.enabled ? POLL : false),
  });
  useRowsFollowCloud(status.data);
  const on = !!status.data?.enabled;
  const signIns = useQuery({ ...cloudSignIns, enabled: !!status.data, refetchInterval: on ? POLL : false });
  const grants = useQuery({ ...cloudGrants, enabled: !!status.data });
  // a chat's code was typed on its page: the grant count changed, the list is read again
  const granted = status.data?.grants;
  const seen = useRef(granted);
  useEffect(() => {
    if (seen.current !== undefined && granted !== seen.current)
      void client.invalidateQueries({ queryKey: cloudGrants.queryKey });
    seen.current = granted;
  }, [granted, client]);
  const put = (s: CloudAccess) => client.setQueryData(cloudAccess.queryKey, s);
  // keyboard: the pressed «Открыть доступ» is replaced by the switch row; focus goes to the switch and then to the
  // next action («Войти», «Разрешить») when it appears, as long as the person has not moved it elsewhere (R8)
  const box = useRef<HTMLDivElement>(null);
  const link = useOpenLink();
  const follow = useRef(false);
  const toggle = useMutation({
    mutationFn: (v: boolean) => (v ? startCloud() : stopCloud()),
    onSuccess: (data, v) => {
      put(data);
      follow.current = v;
    },
  });
  const placed = useRef<HTMLElement | null>(null); // what this effect focused last
  useEffect(() => {
    const root = box.current;
    const now = status.data;
    if (!follow.current || !root || !now) return;
    const active = document.activeElement;
    // the person moved focus elsewhere, also inside the section: leave it there (recheck F4)
    if (active && active !== document.body && active !== placed.current) {
      follow.current = false;
      return;
    }
    const step = root.querySelector<HTMLElement>(".cloud-set__step button");
    const target = step ?? root.querySelector<HTMLElement>('[role="switch"]');
    target?.focus();
    placed.current = target;
    if (step || !now.enabled || now.state === "on") follow.current = false;
  }, [status.data]);

  if (status.isPending) return <p role="status">{t("cloud.loading")}</p>;
  if (status.isError) return <p role="alert">{errorText(status.error, t("cloud.offline"))}</p>;
  if (status.data === null) return <p className="muted">{t("cloud.unavailable")}</p>;
  const s = status.data;
  const canOpen = s.one_button || (s.own_address && !!s.address);
  return (
    <div className="cloud-set" ref={box}>
      {s.enabled ? (
        <div className="cloud-set__row">
          <span>
            <span className="cloud-set__name">{t("cloud.switch")}</span>
            <small className="muted">{t("cloud.switch_hint")}</small>
          </span>
          <Switch
            label={t("cloud.switch")}
            checked
            disabled={!person || toggle.isPending}
            onChange={(v) => toggle.mutate(v)}
          />
        </div>
      ) : (
        <OpenAccess
          s={s}
          person={person}
          canOpen={canOpen}
          pending={toggle.isPending}
          onOpen={() => toggle.mutate(true)}
        />
      )}
      {toggle.error && <p role="alert">{errorText(toggle.error, t("cloud.offline"))}</p>}
      {!s.enabled && s.detail && <Reason detail={s.detail} />}
      {!s.enabled && s.address && s.own_address && (
        <p className="muted cloud-set__note">{t("cloud.off_tunnel")}</p>
      )}
      {/* one live region for every state change, kept mounted, so each step is announced (R8) */}
      <div className="cloud-set__live" role="status">
        {s.enabled && <Progress s={s} link={link} />}
      </div>
      {/* the fallback link has its own live region, outside the status one, so it is announced once (recheck F3) */}
      {s.enabled && (s.state === "needs_sign_in" || s.state === "needs_approval") && (
        <LinkFallback url={link.opened === s.action_url ? s.action_url : null} />
      )}
      {s.enabled && s.state === "on" && (
        <>
          {s.connector_url && <Connector url={s.connector_url} />}
          <ConnectWindow s={s} person={person} onDone={put} />
          <p className="muted cloud-set__note">{t("cloud.while_on")}</p>
          <SignIns
            items={signIns.data?.requests ?? []}
            crystals={signIns.data?.crystals ?? []}
            person={person}
          />
        </>
      )}
      <OwnAddress s={s} person={person} onDone={put} />
      <Grants items={grants.data ?? []} crystals={signIns.data?.crystals ?? []} person={person} />
    </div>
  );
}

/** Выключено: одна кнопка и одна фраза правды о том, кто даёт адрес. */
function OpenAccess({
  s,
  person,
  canOpen,
  pending,
  onOpen,
}: {
  s: CloudAccess;
  person: boolean;
  canOpen: boolean;
  pending: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="cloud-set__open">
      <p className="cloud-set__lead">
        <Icon name="cloud" />
        <span>{t("cloud.switch_hint")}</span>
      </p>
      {s.one_button && !s.own_address && <small className="muted">{t("cloud.third_party")}</small>}
      <Button isDisabled={!person || !canOpen} isPending={pending} onPress={onOpen}>
        <Icon name="cloud" />
        {t("cloud.open")}
      </Button>
      {!canOpen && <small className="muted">{t("cloud.detail.not_shipped")}</small>}
    </div>
  );
}

/** Включено, адрес ещё не готов: что происходит и одно действие человека (вход, разрешение) в браузере. */
function Progress({ s, link }: { s: CloudAccess; link: ReturnType<typeof useOpenLink> }) {
  const { t } = useTranslation();
  if (s.state === "on") return <StateLine s={s} />;
  if (s.state === "needs_sign_in" || s.state === "needs_approval") {
    const sign = s.state === "needs_sign_in";
    return (
      <div className="cloud-set__row cloud-set__step">
        <span>{t(sign ? "cloud.sign_in_hint" : "cloud.approve_hint")}</span>
        <Button size="sm" isDisabled={!s.action_url} onPress={() => s.action_url && link.open(s.action_url)}>
          <Icon name="external" />
          {t(sign ? "cloud.sign_in" : "cloud.approve")}
        </Button>
      </div>
    );
  }
  if (s.state === "starting")
    return (
      <p className="cloud-set__state">
        <span className="cloud-set__spin" aria-hidden="true">
          <Icon name="refresh" />
        </span>
        {s.detail ? t("cloud.checking") : t("cloud.starting")}
      </p>
    );
  return <StateLine s={s} />;
}

function Reason({ detail }: { detail: string }) {
  const { t } = useTranslation();
  const key = detailKey(detail);
  return (
    <p className="cloud-set__state" role="alert">
      <Icon name="warn" />
      <span>
        {/* only translated words on screen: the engine's own text stays in the service log (R9) */}
        {t(`cloud.detail.${key}`)}
      </span>
    </p>
  );
}

function StateLine({ s }: { s: CloudAccess }) {
  const { t } = useTranslation();
  const ok = s.state === "on";
  return (
    <>
      <p className={ok ? "cloud-set__state cloud-set__state--on" : "cloud-set__state"}>
        <Icon name={ok ? "check" : "warn"} />
        {ok ? t("cloud.state_on") : t(`cloud.detail.${detailKey(s.detail)}`)}
      </p>
      {/* адрес готов по словам помощника; проверка с этого же компьютера не прошла — заметка, не тревога */}
      {ok && s.detail && <p className="muted cloud-set__note">{t(`cloud.detail.${detailKey(s.detail)}`)}</p>}
    </>
  );
}

/** «Свой адрес»: для тех, у кого свой способ дать адрес; свёрнут, пока адрес не свой. */
function OwnAddress({
  s,
  person,
  onDone,
}: {
  s: CloudAccess;
  person: boolean;
  onDone: (s: CloudAccess) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(s.own_address || !s.one_button);
  return (
    <div className="cloud-set__own">
      <button type="button" className="conn__foldbtn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name={open ? "down" : "chev"} size={13} />
        {t("cloud.own")}
      </button>
      {open && <Address s={s} person={person} onDone={onDone} />}
    </div>
  );
}

function Address({
  s,
  person,
  onDone,
}: {
  s: CloudAccess;
  person: boolean;
  onDone: (s: CloudAccess) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const own = s.own_address ? (s.address ?? "") : "";
  const [value, setValue] = useState(own);
  useEffect(() => setValue(own), [own]);
  const save = useMutation({ mutationFn: () => setCloudAddress(value.trim() || null), onSuccess: onDone });
  const check = useMutation({ mutationFn: checkCloud, onSuccess: onDone });
  const changed = value.trim() !== own;
  return (
    <div className="cloud-set__address">
      <label htmlFor={id} className="cloud-set__name">
        {t("cloud.address")}
      </label>
      <div className="cloud-set__line">
        <input
          id={id}
          className="fld"
          type="url"
          inputMode="url"
          placeholder="https://amemo.example.ts.net"
          value={value}
          disabled={!person || save.isPending}
          onChange={(e) => setValue(e.target.value)}
        />
        {changed ? (
          <Button size="sm" isPending={save.isPending} isDisabled={!person} onPress={() => save.mutate()}>
            {t("cloud.save")}
          </Button>
        ) : (
          <IconButton
            icon="refresh"
            label={t("cloud.check")}
            isDisabled={!person || !own || check.isPending}
            onPress={() => check.mutate()}
          />
        )}
      </div>
      <small className="muted">{t("cloud.address_hint", { port: s.cloud_port ?? "—" })}</small>
      {(save.error || check.error) && (
        <p role="alert">{errorText(save.error || check.error, t("cloud.offline"))}</p>
      )}
    </div>
  );
}

function Connector({ url }: { url: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="cloud-set__address">
      <span className="cloud-set__name">{t("cloud.connector")}</span>
      <div className="cloud-set__line">
        <code className="cloud-set__url">{url}</code>
        <IconButton
          icon={copied ? "check" : "copy"}
          label={t("cloud.copy")}
          onPress={() => {
            void navigator.clipboard?.writeText(url).then(() => setCopied(true));
          }}
        />
      </div>
      <small className="muted">{t("cloud.connector_hint")}</small>
    </div>
  );
}

function SignIns({
  items,
  crystals,
  person,
}: {
  items: CloudSignIn[];
  crystals: CloudCrystal[];
  person: boolean;
}) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <section className="cloud-set__group" aria-label={t("cloud.waiting")}>
      <h3 className="cloud-set__name">{t("cloud.waiting")}</h3>
      <ul className="cloud-list">
        {items.map((r) => (
          <SignInRow key={r.id} r={r} crystals={crystals} person={person} />
        ))}
      </ul>
    </section>
  );
}

/** Одна просьба о входе: кто это — по адресу возврата; пустить можно, только введя код со страницы входа. */
const FRESH = 120; // с: пустить можно только свежий запрос (служба отвечает 409 too_old на старый)

/** Одна просьба о входе: кто это — по адресу возврата; «Пустить» показывает код, который человек вводит на
 * странице входа в чате. Сам код никому не сообщают. */
function SignInRow({ r, crystals, person }: { r: CloudSignIn; crystals: CloudCrystal[]; person: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  // по умолчанию — только основной кристалл; остальные человек отмечает сам
  const [chosen, setChosen] = useState<string[]>(() => crystals.filter((c) => c.main).map((c) => c.id));
  const [code, setCode] = useState<string | null>(null);
  const decide = useMutation({
    mutationFn: (v: { decision: "approve" | "deny"; write: boolean }) =>
      decideSignIn(r.id, v.decision, v.write, chosen),
    onSuccess: (done) => setCode(done.confirm ?? null),
    onSettled: () => client.invalidateQueries({ queryKey: ["cloud-access"] }),
  });
  const busy = !person || decide.isPending;
  const stale = r.age_seconds > FRESH && !r.approved;
  if (code)
    return (
      <li className="cloud-item cloud-item--ask">
        <span className="cloud-item__main">
          <span className="cloud-item__title">{r.redirect_host}</span>
          <small className="muted">{t("cloud.type_code")}</small>
        </span>
        <span className="sr-only">{t("cloud.code_label")}</span>
        <strong className="cloud-item__code">{code}</strong>
        <p className="cloud-item__warn cloud-item__secret">{t("cloud.never_share")}</p>
      </li>
    );
  return (
    <li className="cloud-item cloud-item--ask">
      <span className="cloud-item__main">
        <span className="cloud-item__title">
          {!r.known && <Icon name="warn" />}
          {r.redirect_host}
        </span>
        <small className="muted">
          {t("cloud.calls_itself", { name: r.client_name })}
          {r.name_unverified && <strong className="cloud-item__warn"> {t("cloud.unverified")}</strong>}
          {!r.known && ` · ${t("cloud.unknown_host")}`} · {t("cloud.age", { seconds: r.age_seconds })}
        </small>
      </span>
      <fieldset className="cloud-item__crystals">
        <legend className="cloud-item__code-label">{t("cloud.crystals_prompt")}</legend>
        {crystals.map((c) => (
          <label key={c.id} className="cloud-item__crystal">
            <input
              type="checkbox"
              checked={chosen.includes(c.id)}
              disabled={busy}
              onChange={(e) =>
                setChosen((was) => (e.target.checked ? [...was, c.id] : was.filter((id) => id !== c.id)))
              }
            />
            <span>
              {c.name}
              {c.team && <small className="muted cloud-item__team">{t("cloud.team_crystal")}</small>}
            </span>
          </label>
        ))}
      </fieldset>
      {stale && <p className="muted">{t("cloud.too_old")}</p>}
      <span className="cloud-item__acts">
        <Button
          size="sm"
          isDisabled={busy || stale || chosen.length === 0}
          onPress={() => decide.mutate({ decision: "approve", write: false })}
        >
          {t("cloud.allow_read")}
        </Button>
        {r.write_requested && (
          <Button
            size="sm"
            variant="ghost"
            isDisabled={busy || stale || chosen.length === 0}
            onPress={() => decide.mutate({ decision: "approve", write: true })}
          >
            {t("cloud.allow_write")}
          </Button>
        )}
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

/** «Подключить чат»: окно на 10 минут, в которое вход из чата попадает в список; первое «Пустить» его закрывает. */
function ConnectWindow({
  s,
  person,
  onDone,
}: {
  s: CloudAccess;
  person: boolean;
  onDone: (s: CloudAccess) => void;
}) {
  const { t, i18n } = useTranslation();
  const open = useMutation({ mutationFn: openCloudWindow, onSuccess: onDone });
  const until = s.window_until ? new Date(s.window_until) : null;
  return (
    <div className="cloud-set__row">
      <span>
        <span className="cloud-set__name">{t("cloud.connect")}</span>
        <small className="muted">
          {until
            ? t("cloud.window_open", {
                time: until.toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" }),
              })
            : t("cloud.window_hint")}
        </small>
      </span>
      <Button
        size="sm"
        isDisabled={!person || open.isPending}
        isPending={open.isPending}
        onPress={() => open.mutate()}
      >
        <Icon name="plus" />
        {t("cloud.connect")}
      </Button>
    </div>
  );
}

function Grants({
  items,
  crystals,
  person,
}: {
  items: CloudGrant[];
  crystals: CloudCrystal[];
  person: boolean;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const revoke = useMutation({
    mutationFn: revokeGrant,
    onSettled: () => client.invalidateQueries({ queryKey: ["cloud-access"] }),
  });
  if (!items.length) return null;
  const day = (iso: string) => new Date(iso).toLocaleDateString(i18n.language);
  return (
    <section className="cloud-set__group" aria-label={t("cloud.granted")}>
      <h3 className="cloud-set__name">{t("cloud.granted")}</h3>
      <ul className="cloud-list">
        {items.map((g) => (
          <li key={g.id} className="cloud-item">
            <span className="cloud-item__main">
              <span className="cloud-item__title">
                {!g.known && <Icon name="warn" />}
                {g.redirect_host}
              </span>
              <small className="muted">
                {t("cloud.calls_itself", { name: g.client_name })}
                {g.name_unverified && <strong className="cloud-item__warn"> {t("cloud.unverified")}</strong>}{" "}
                · {g.write ? t("cloud.scope_write") : t("cloud.scope_read")} ·{" "}
                {g.crystals.map((id) => crystals.find((c) => c.id === id)?.name ?? id).join(", ")} ·{" "}
                {t("cloud.since", { day: day(g.created_at) })} ·{" "}
                {g.last_used_at ? t("cloud.used", { day: day(g.last_used_at) }) : t("cloud.never_used")}
              </small>
            </span>
            <IconButton
              icon="trash"
              label={t("cloud.revoke")}
              isDisabled={!person || revoke.isPending}
              onPress={() => revoke.mutate(g.id)}
            />
          </li>
        ))}
      </ul>
      {revoke.error && <p role="alert">{errorText(revoke.error, t("cloud.offline"))}</p>}
    </section>
  );
}
