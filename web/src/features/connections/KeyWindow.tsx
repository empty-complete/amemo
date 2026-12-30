// «Другое приложение»: a name, where it works and its rights, then the key. The key is in the answer of its making
// only, so this window holds it until it is closed, and closing it before a copy asks first.
import { Button } from "@heroui/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import {
  addressPending,
  checkKey,
  createKey,
  type NewKey,
  type RestoredGrant,
  restoredGrants,
  startCloud,
  stopCloud,
} from "../cloud/api";
import { RightsList } from "../rights/RightsList";
import { chosen, type Rights, wider } from "../rights/rights";
import { Fault, Row } from "../settings/Row";
import { useApps } from "./apps";
import { Copy } from "./Copy";
import { Guard, useLoss } from "./Guard";
import { addressReady, type Step, Steps, useOpening, whyClosed } from "./opening";
import type { KeyForm } from "./state";

/** So many keys can be there at once (http_cloud, MAX_KEYS). */
const LIMIT = 20;
const LONGEST = 60;
const EMPTY: KeyForm = { name: "", outside: false, choices: [] };

/** The rights of an access that a restored copy has switched off, as they were. */
function asBefore(rights: Rights, { rights: had }: RestoredGrant): Rights {
  return {
    ...rights,
    own: { mode: had.own },
    cloud: { mode: had.cloud },
    crystals: rights.crystals.map((c) => {
      const mode = had.crystals[c.id] ?? "deny";
      return { ...c, mode, effective: wider(mode, c.server) ? c.server : mode, named: mode !== had[c.sort] };
    }),
  };
}

export function KeyWindow({
  form: given = EMPTY,
  go: pressed = false,
  onClose,
}: {
  form?: KeyForm;
  /** All was typed and pressed before the address was asked for. */
  go?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { cloud, places, proposal, grants, refresh, put, show, deeds } = useApps();
  const field = useId();
  const input = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState(given);
  const [taken, setTaken] = useState(false);
  const [way, setWay] = useState(false);
  const { name, outside, choices, replaces } = form;
  const typed = name.trim();

  const restored = useQuery({ ...restoredGrants, enabled: !!replaces }).data;
  const old = restored?.find((g) => g.id === replaces);
  // what stood there from the start is nobody's work
  const first = replaces ? { name: old?.client_name ?? typed, outside: old?.outside ?? outside } : EMPTY;
  const wrote = !!typed && typed !== first.name;
  const guard = useLoss(wrote || choices.length > 0 || outside !== first.outside, onClose);
  // the usual rights do not stand in for those of before, not even for a moment
  const base = replaces && !restored ? undefined : proposal && old ? asBefore(proposal, old) : proposal;
  const draft = base && choices.reduce(chosen, base);
  const nothing = !draft?.crystals.some((c) => c.effective !== "deny");

  const make = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      if (!draft) return null;
      if (outside && !addressReady(cloud)) {
        const now = put(await startCloud());
        if (!addressReady(now)) return null;
      }
      // rights nobody has touched stay as they were, to the last crystal
      return createKey({ name: typed, outside, replaces }, replaces && !choices.length ? null : draft);
    },
    onSuccess: (made) => {
      if (made) void refresh();
    },
  });
  const { mutate } = make;
  const made = make.data;

  // the address was the last thing the key waited for
  const waited = way ? addressReady(cloud) : pressed && !!draft && (!outside || addressReady(cloud));
  const once = useRef(false);
  useEffect(() => {
    if (!waited || once.current) return;
    once.current = true;
    mutate();
  }, [waited, mutate]);
  const own = () =>
    show({ what: "address", back: { what: "key", form: { ...form, name: typed }, go: true } });
  /** Out of the steps, back to the form with all that was typed. */
  const cancel = () => {
    setWay(false);
    // the address was on its way for this key alone
    const used = grants?.some((g) => (g.kind === "sign_in" || g.outside) && !g.outdated);
    if (addressPending(cloud) && !used) stopCloud().then(put, deeds.refused);
  };

  const change = (part: Partial<KeyForm>) => setForm((was) => ({ ...was, ...part }));
  const go = () => {
    const same = (p: (typeof places)[number]) =>
      p.kind === "key" && !p.grants.includes(replaces ?? "") && p.name.toLowerCase() === typed.toLowerCase();
    if (places.some(same)) {
      setTaken(true);
      input.current?.focus();
      return;
    }
    if (!outside || (cloud?.own_address && cloud.address) || addressReady(cloud)) return mutate();
    if (!cloud?.one_button) return own();
    once.current = false;
    setWay(true);
  };

  const keys = places.filter((p) => p.kind === "key" && p.state !== "restored").length;
  const full =
    (keys >= LIMIT && !make.isSuccess) ||
    (make.error instanceof ApiError && make.error.code === "too_many_keys");
  if (full) return <Full onClose={onClose} />;
  if (made) return <Made made={made} onClose={onClose} />;

  const closed = cloud && make.isSuccess ? whyClosed(cloud) : null;
  const wrong: Wrong | null = make.error
    ? { bad: errorText(make.error, t("region.offline")) }
    : closed
      ? { bad: t("apps.site.no_address"), why: t(closed.key, { port: closed.port }) }
      : null;
  if (way)
    return (
      <Window className="modal appwin" title={typed} onOpenChange={(open) => !open && cancel()}>
        <Way waits={make.isPending} wrong={wrong} again={() => mutate()} own={own} cancel={cancel} />
      </Window>
    );

  const start = outside && !addressReady(cloud) && !(cloud?.own_address && cloud.address);
  const ready = !!typed && !nothing && !make.isPending;
  return (
    <Window
      className="modal appwin"
      title={t("apps.other")}
      busy={make.isPending}
      onOpenChange={(open) => !open && guard.close()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) go();
        }}
      >
        <div className="settings__row">
          <label className="settings__label" htmlFor={field}>
            {t("apps.key.name")}
          </label>
          <span className="settings__ctl">
            <input
              ref={input}
              id={field}
              className="fld"
              maxLength={LONGEST}
              autoComplete="off"
              placeholder={t("apps.key.example")}
              value={name}
              aria-invalid={taken || undefined}
              aria-describedby={taken ? `${field}-taken` : undefined}
              onChange={(e) => {
                change({ name: e.target.value });
                setTaken(false);
                guard.back();
              }}
            />
            {taken && (
              <span id={`${field}-taken`} className="fielderr" role="alert">
                {t("apps.key.taken")}
              </span>
            )}
          </span>
        </div>
        <Row label={t("apps.key.where")} info={t("apps.key.where_info")}>
          <Select
            line
            label={t("apps.key.where")}
            value={outside ? "net" : "here"}
            onChange={(where) => change({ outside: where === "net" })}
          >
            <option value="here">{t("apps.at.here")}</option>
            <option value="net">{t("apps.at.net")}</option>
          </Select>
        </Row>
        <button type="submit" hidden />
      </form>
      {draft && (
        <div className="rights-window">
          <RightsList draft={draft} onChoose={(choice) => change({ choices: [...choices, choice] })} />
        </div>
      )}
      {wrong && (
        <Fault role="alert" why={wrong.why}>
          {wrong.bad}
        </Fault>
      )}
      <WindowFoot>
        {guard.asking ? (
          <Guard
            text={t(wrote ? "apps.own.lose" : "apps.own.lose_choice")}
            back={guard.back}
            onClose={onClose}
          />
        ) : (
          <>
            <Button variant="outline" isDisabled={make.isPending} onPress={guard.close}>
              {t("apps.do.cancel")}
            </Button>
            <Button isPending={make.isPending} isDisabled={!ready} onPress={go}>
              <span>{t(start ? "apps.do.next" : "apps.key.make")}</span>
              {make.isPending && <span className="setwheel" aria-hidden="true" />}
            </Button>
          </>
        )}
      </WindowFoot>
    </Window>
  );
}

type Wrong = { bad: string; why?: string };

/** There is no address on the internet yet: the steps of Tailscale, then the key comes by itself. */
function Way({
  waits,
  wrong,
  again,
  own,
  cancel,
}: {
  /** The key is being made. */
  waits: boolean;
  /** Why it was not. */
  wrong: Wrong | null;
  again: () => void;
  own: () => void;
  cancel: () => void;
}) {
  const { t } = useTranslation();
  const opening = useOpening(cancel, own);
  const steps: Step[] = [...opening.steps, { name: t("apps.key.get") }];
  const now = Math.min(opening.step, 2);
  const state: Partial<Wrong> & { waits: boolean } = now === 2 ? { waits, ...wrong } : opening;
  return (
    <>
      <Steps steps={steps} now={now} waits={state.waits} bad={state.bad} why={state.why} />
      <WindowFoot>
        {now < 2 ? (
          opening.foot
        ) : (
          <>
            <Button variant="outline" onPress={cancel}>
              {t("apps.do.cancel")}
            </Button>
            {wrong && <Button onPress={again}>{t("apps.do.again")}</Button>}
          </>
        )}
      </WindowFoot>
    </>
  );
}

const rowOf = (id?: string) =>
  document.querySelector<HTMLElement>(id ? `[data-place="${id}"]` : '[data-place^="key:"]');

function Full({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Window className="modal appwin" title={t("apps.other")} onOpenChange={(open) => !open && onClose()}>
      <p>{t("apps.key.limit")}</p>
      <WindowFoot>
        <Button variant="outline" onPress={onClose}>
          {t("apps.do.cancel")}
        </Button>
        <Button
          onPress={() => {
            // the window has let go of the focus by then
            flushSync(onClose);
            const row = rowOf();
            row?.scrollIntoView?.({ block: "center" });
            row?.querySelector<HTMLElement>(".setitem__menu button")?.focus({ preventScroll: true });
          }}
        >
          {t("apps.key.to_list")}
        </Button>
      </WindowFoot>
    </Window>
  );
}

type Form = "mcp_servers" | "vscode" | "command";
const FORMS: Record<Form, string> = {
  mcp_servers: "apps.key.file",
  vscode: "apps.key.vscode",
  command: "apps.key.command",
};

/** The key is made: what to put into the app, and whether the app has come. */
function Made({ made, onClose }: { made: NewKey; onClose: () => void }) {
  const { t } = useTranslation();
  const { places } = useApps();
  const { grant, key, address, texts } = made;
  const [form, setForm] = useState<Form>("mcp_servers");
  const paste = t(form === "command" ? "apps.key.terminal" : "apps.key.paste");
  const [copied, setCopied] = useState(false);
  const id = `key:${grant.id}`;
  const came = places.some((p) => p.id === id && p.state === "connected");
  // amemo goes to the address with the key itself: a wrong one would be waited at for ever
  const check = useQuery({
    queryKey: ["key-check", grant.id],
    queryFn: () => checkKey(key),
    enabled: !came,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const { ok, reason } = check.data ?? {};
  // not_from_here: only this computer cannot see the address, apps still reach it
  const silent = !came && !check.isFetching && ok === false && reason !== "not_from_here";
  const leave = () => {
    onClose();
    // the new row is shown, not left under the edge
    rowOf(id)?.scrollIntoView?.({ block: "nearest" });
  };
  const guard = useLoss(!copied && !came, leave);
  const took = () => setCopied(true);
  return (
    <Window
      className="modal appwin"
      title={grant.client_name}
      onOpenChange={(open) => !open && guard.close()}
    >
      <div>
        {address && (
          <Row label={t("apps.mcp.name")}>
            <Copy value={address} what={t("apps.key.the_address")} />
          </Row>
        )}
        <Row label={t("apps.key.key")} info={t("apps.key.once")} tone="warning">
          <Copy block value={key} what={t("apps.key.the_key")} onCopied={took} />
        </Row>
        {texts && (
          <>
            <Row long label={paste} info={form === "command" && t("apps.key.history")} tone="warning">
              <Select label={paste} value={form} onChange={(next) => setForm(next as Form)}>
                {Object.entries(FORMS).map(([id, word]) => (
                  <option key={id} value={id}>
                    {t(word)}
                  </option>
                ))}
              </Select>
            </Row>
            <Copy block value={texts[form]} what={t("apps.step.the_text")} onCopied={took} />
          </>
        )}
      </div>
      <WindowFoot>
        {guard.asking ? (
          <Guard text={t("apps.key.lose")} back={guard.back} onClose={leave} />
        ) : silent ? (
          <>
            <Fault role="alert">{t("apps.state.down")}</Fault>
            <Button variant="outline" onPress={() => void check.refetch()}>
              {t("apps.do.again")}
            </Button>
            <Button variant="outline" onPress={guard.close}>
              {t("apps.do.done")}
            </Button>
          </>
        ) : (
          <>
            <Live came={came} />
            <Button variant="outline" onPress={guard.close}>
              {t("apps.do.done")}
            </Button>
          </>
        )}
      </WindowFoot>
    </Window>
  );
}

/** «Ждём, когда приложение подключится…», then «Подключено». */
export function Live({ came }: { came: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="setwait apps__live" data-came={came || undefined} role="status">
      {came ? <Icon name="tick" /> : <span className="setwheel" aria-hidden="true" />}
      {t(came ? "apps.state.connected" : "apps.step.wait")}
    </div>
  );
}
