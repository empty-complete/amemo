// «Подключения → Облачные чаты»: доступ из облачных чатов (Claude, ChatGPT) к amemo на этом компьютере. Выключен по
// умолчанию; включает, задаёт адрес, подключает чат и меняет его права только человек. Чат, который ждёт решения, —
// выше на том же экране (CloudAsks).
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { IconButton } from "../../ui/IconButton";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { useRowsFollowCloud } from "../connections/connections";
import { Switch } from "../settings/Row";
import {
  CHATGPT_PAGE,
  type CloudAccess,
  checkCloud,
  claudeLink,
  cloudAccess,
  cloudGrants,
  cloudSignIns,
  detailKey,
  openCloudWindow,
  openedHere,
  policyPage,
  POLL,
  setCloudAddress,
  startCloud,
  stopCloud,
  useAskAway,
  usePerson,
  waitKey,
} from "./api";
import { Grants } from "./Grants";
import { LinkFallback, useChatPage, useOpenLink } from "./OpenLink";
import "./i18n/load";
import "./cloud.css";

export function CloudSection() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const person = usePerson();
  const away = useAskAway();
  const status = useQuery({
    ...cloudAccess,
    // while access is on the section keeps rereading it: a lost address or a new grant shows without reopening
    // (recheck N2)
    refetchInterval: (query) => (query.state.data?.enabled ? POLL : false),
    refetchIntervalInBackground: away,
  });
  useRowsFollowCloud(status.data);
  const signIns = useQuery({ ...cloudSignIns, enabled: !!status.data }); // names of the crystals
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
  // keyboard: after the switch is turned on, focus goes to the next action («Войти», «Разрешить») when it appears,
  // as long as the person has not moved it elsewhere (R8)
  const box = useRef<HTMLDivElement>(null);
  const link = useOpenLink();
  const follow = useRef(false);
  const placed = useRef<HTMLElement | null>(null); // what this effect focused last, or the pressed switch
  const toggle = useMutation({
    mutationFn: (v: boolean) => (v ? startCloud() : stopCloud()),
    onSuccess: (data, v) => {
      // the switch the person pressed holds the focus: the next action («Войти») may take it from there
      placed.current = box.current?.querySelector<HTMLElement>('[role="switch"]') ?? null;
      put(data);
      follow.current = v;
    },
  });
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
      {/* one form in every state: the switch */}
      <div className="cloud-set__row">
        <span>
          <span className="cloud-set__name">{t("cloud.switch")}</span>
        </span>
        <Switch
          label={t("cloud.switch")}
          checked={s.enabled}
          disabled={!person || (!s.enabled && !canOpen)}
          onChange={(v) => {
            if (!toggle.isPending) toggle.mutate(v);
          }}
        />
      </div>
      {!s.enabled && s.one_button && !s.own_address && (
        <small className="muted cloud-set__note">{t("cloud.third_party")}</small>
      )}
      {!s.enabled && !canOpen && (
        <small className="muted cloud-set__note">{t("cloud.detail.not_shipped")}</small>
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
        <LinkFallback url={openedHere(s, link.opened)} />
      )}
      {s.enabled && s.state === "on" && (
        <>
          <ConnectWindow s={s} person={person} onDone={put} />
          {s.connector_url && <Connector url={s.connector_url} />}
        </>
      )}
      <OwnAddress s={s} person={person} onDone={put} />
      <Grants items={grants.data ?? []} crystals={signIns.data?.crystals ?? []} person={person} />
    </div>
  );
}

/** Включено, адрес ещё не готов: что происходит и одно действие человека (вход, разрешение) в браузере. */
function Progress({ s, link }: { s: CloudAccess; link: ReturnType<typeof useOpenLink> }) {
  const { t } = useTranslation();
  if (s.state === "on") return <StateLine s={s} />;
  if (s.state === "needs_sign_in" || s.state === "needs_approval") {
    const sign = s.state === "needs_sign_in";
    const policy = policyPage(s);
    return (
      <div className="cloud-set__row cloud-set__step">
        <span>{t(waitKey(s, sign ? "cloud.sign_in_hint" : "cloud.approve_hint"))}</span>
        <div className="cloud-set__acts">
          {policy && (
            <Button
              size="sm"
              variant={policy.only ? "primary" : "outline"}
              onPress={() => link.open(policy.url)}
            >
              <Icon name="external" />
              {t("cloud.policy")}
            </Button>
          )}
          {!policy?.only && (
            <Button
              size="sm"
              isDisabled={!s.action_url}
              onPress={() => s.action_url && link.open(s.action_url)}
            >
              <Icon name="external" />
              {t(sign ? "cloud.sign_in" : "cloud.approve")}
            </Button>
          )}
        </div>
      </div>
    );
  }
  if (s.state === "starting")
    return (
      <p className="cloud-set__state">
        <span className="cloud-set__spin" aria-hidden="true">
          <Icon name="refresh" />
        </span>
        {t(waitKey(s, "cloud.starting"))}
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
      <span className="cloud-set__label">
        <label htmlFor={id} className="cloud-set__name">
          {t("cloud.address")}
        </label>
        <InfoTip>{t("cloud.address_hint", { port: s.cloud_port ?? "—" })}</InfoTip>
      </span>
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

/** Подключить чат: окно на 10 минут, в которое вход из чата попадает в список; первое разрешение его
 * закрывает. «Добавить в Claude» и «Открыть ChatGPT» тем же нажатием открывают страницу чата, прочим чатам
 * хватает адреса. */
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
  const page = useChatPage();
  // what to paste on the page of ChatGPT; it stays while the window is open: the person comes back to it
  const [paste, setPaste] = useState("");
  const until = s.window_until ? new Date(s.window_until) : null;
  const url = s.connector_url;
  const can = { isDisabled: !person, isPending: open.isPending };
  const claude = (address: string) => {
    setPaste("");
    page.open(claudeLink(address)); // first: a browser opens a page only inside the press itself
    open.mutate();
  };
  const chatgpt = async (address: string) => {
    open.mutate();
    // the address is copied before the new page takes the focus: a page without it may not write the clipboard
    try {
      await navigator.clipboard.writeText(address);
      setPaste(t("cloud.chatgpt_paste"));
    } catch {
      setPaste(t("connections.copy_failed"));
    }
    page.open(CHATGPT_PAGE);
  };
  return (
    <div className="cloud-set__connect">
      <div className="conn__top">
        {url && (
          <>
            <Button size="sm" data-chat="claude-web" {...can} onPress={() => claude(url)}>
              <Icon name="external" />
              {t("cloud.add_claude")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              data-chat="chatgpt"
              {...can}
              onPress={() => void chatgpt(url)}
            >
              <Icon name="external" />
              {t("cloud.open_chatgpt")}
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="outline"
          data-chat="other"
          {...can}
          onPress={() => {
            setPaste("");
            page.forget();
            open.mutate();
          }}
        >
          <Icon name="plus" />
          {t("cloud.connect")}
        </Button>
      </div>
      {/* before the press the button says it; while the window is open — what to paste and until when */}
      <small className="muted cloud-set__live" role="status">
        {until ? paste : ""}
      </small>
      {until && (
        <small className="muted">
          {t("cloud.window_open", {
            time: until.toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" }),
          })}
        </small>
      )}
      {open.error && <p role="alert">{errorText(open.error, t("cloud.offline"))}</p>}
      <LinkFallback url={until ? page.opened : null} />
    </div>
  );
}
