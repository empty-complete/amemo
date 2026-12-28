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
  type CloudGrant,
  checkKey,
  createKey,
  type NewKey,
  restoredGrants,
  startCloud,
  stopCloud,
} from "../cloud/api";
import { RightsList } from "../rights/RightsList";
import { chosen, type Mode, type Rights, wider } from "../rights/rights";
import { Fault, Row } from "../settings/Row";
import { useApps } from "./apps";
import { Copy } from "./Copy";
import { addressReady, type Step, Steps, useOpening, whyClosed } from "./opening";
import type { KeyForm } from "./state";

/** So many keys can be there at once (http_cloud, MAX_KEYS). */
const LIMIT = 20;
const LONGEST = 60;
const EMPTY: KeyForm = { name: "", outside: false, choices: [] };

/** The rights of an access that a restored copy has switched off, no narrower than they were: a crystal it wrote in
 * is not told apart from one it only read. */
function asBefore(rights: Rights, old: CloudGrant): Rights {
  const mode = (id: string): Mode => (!old.crystals.includes(id) ? "deny" : old.write ? "service" : "read");
  const of = (sort: "own" | "cloud") =>
    rights.crystals.some((c) => c.sort === sort && mode(c.id) !== "deny")
      ? { mode: old.write ? ("service" as const) : ("read" as const) }
      : { mode: "deny" as const };
  const groups = { own: of("own"), cloud: of("cloud") };
  return {
    ...rights,
    ...groups,
    crystals: rights.crystals.map((c) => {
      const right = mode(c.id);
      const effective = wider(right, c.server) ? c.server : right;
      return { ...c, mode: right, effective, named: right !== groups[c.sort].mode };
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
  const [asking, ask] = useState(false);
  const { name, outside, choices, replaces } = form;
  const typed = name.trim();

  const restored = useQuery({ ...restoredGrants, enabled: !!replaces }).data;
  const old = restored?.find((g) => g.id === replaces);
  const base = proposal && old ? asBefore(proposal, old) : proposal;
  const draft = base && choices.reduce(chosen, base);
  const nothing = !draft?.crystals.some((c) => c.effective !== "deny");

  const make = useMutation({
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

  const cancel = () => {
    onClose();
    const used = grants?.some((g) => (g.kind === "sign_in" || g.outside) && !g.outdated);
    if (way && addressPending(cloud) && !used) stopCloud().then(put, deeds.refused);
  };
  const opening = useOpening(cancel, () =>
    show({ what: "address", back: { what: "key", form: { ...form, name: typed }, go: true } }),
  );

  // the address was the last thing the key waited for
  const waited = (way && opening.ready) || (pressed && !!draft && (!outside || addressReady(cloud)));
  const once = useRef(false);
  useEffect(() => {
    if (!waited || once.current) return;
    once.current = true;
    mutate();
  }, [waited, mutate]);

  const change = (part: Partial<KeyForm>) => setForm((was) => ({ ...was, ...part }));
  const go = () => {
    const same = (p: (typeof places)[number]) =>
      p.kind === "key" && !p.grants.includes(replaces ?? "") && p.name.toLowerCase() === typed.toLowerCase();
    if (places.some(same)) {
      setTaken(true);
      input.current?.focus();
      return;
    }
    const own = cloud?.own_address && !!cloud.address;
    if (!outside || own || addressReady(cloud)) return mutate();
    if (cloud?.one_button) return setWay(true);
    show({ what: "address", back: { what: "key", form: { ...form, name: typed }, go: true } });
  };
  const close = (open: boolean) => {
    if (open) return;
    if (typed && !replaces && !asking) ask(true);
    else onClose();
  };

  const keys = places.filter((p) => p.kind === "key" && p.state !== "restored").length;
  const full =
    (keys >= LIMIT && !make.isSuccess) ||
    (make.error instanceof ApiError && make.error.code === "too_many_keys");
  if (full) return <Full onClose={onClose} />;
  if (made) return <Made made={made} onClose={onClose} />;

  const closed = cloud && make.isSuccess ? whyClosed(cloud) : null;
  const wrong: { bad: string; why?: string } | null = make.error
    ? { bad: errorText(make.error, t("region.offline")) }
    : closed
      ? { bad: t("apps.site.no_address"), why: t(closed.key, { port: closed.port }) }
      : null;
  if (way) {
    const steps: Step[] = [...opening.steps, { name: t("apps.key.get") }];
    const now = Math.min(opening.step, 2);
    const state: { waits: boolean; bad?: string; why?: string } =
      now === 2 ? { waits: make.isPending, ...wrong } : opening;
    return (
      <Window className="modal appwin" title={typed} onOpenChange={(open) => !open && onClose()}>
        <Steps steps={steps} now={now} waits={state.waits} bad={state.bad} why={state.why} />
        <WindowFoot>
          {now < 2 ? (
            opening.foot
          ) : (
            <>
              <Button variant="outline" onPress={cancel}>
                {t("apps.do.cancel")}
              </Button>
              {wrong && <Button onPress={() => mutate()}>{t("apps.do.again")}</Button>}
            </>
          )}
        </WindowFoot>
      </Window>
    );
  }

  const start = outside && !addressReady(cloud) && !(cloud?.own_address && cloud.address);
  const ready = !!typed && !nothing && !make.isPending;
  return (
    <Window className="modal appwin" title={t("apps.other")} busy={make.isPending} onOpenChange={close}>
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
                ask(false);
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
        {asking ? (
          <Guard text={t("apps.own.lose")} back={() => ask(false)} onClose={onClose} />
        ) : (
          <>
            <Button variant="outline" isDisabled={make.isPending} onPress={() => close(false)}>
              {t("apps.do.cancel")}
            </Button>
            <Button isPending={make.isPending} isDisabled={!ready} onPress={go}>
              {t(start ? "apps.do.next" : "apps.key.make")}
              {make.isPending && <span className="setwheel" aria-hidden="true" />}
            </Button>
          </>
        )}
      </WindowFoot>
    </Window>
  );
}

/** What goes with the window, and the two ways: the safe one takes the focus. */
export function Guard({ text, back, onClose }: { text: string; back: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <p role="alert">{text}</p>
      <Button autoFocus variant="outline" onPress={back}>
        {t("apps.own.back")}
      </Button>
      <Button variant="outline" onPress={onClose}>
        {t("apps.key.close")}
      </Button>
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
  const [copied, setCopied] = useState(false);
  const [asking, ask] = useState(false);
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
  const silent = !came && !check.isFetching && check.data?.ok === false;
  const close = () => {
    if (!copied && !came && !asking) return ask(true);
    onClose();
    // the new row is shown, not left under the edge
    rowOf(id)?.scrollIntoView?.({ block: "nearest" });
  };
  const took = () => setCopied(true);
  return (
    <Window className="modal appwin" title={grant.client_name} onOpenChange={(open) => !open && close()}>
      <div>
        {address && (
          <Row label={t("apps.mcp.name")}>
            <Copy value={address} what={t("apps.key.the_address")} />
          </Row>
        )}
        <Row label={t("apps.key.key")} info={t("apps.key.once")} tone="warning">
          <Copy value={key} what={t("apps.key.the_key")} onCopied={took} />
        </Row>
        {texts && (
          <>
            <Row
              long
              label={t("apps.key.paste")}
              info={form === "command" && t("apps.key.history")}
              tone="warning"
            >
              <Select label={t("apps.key.paste")} value={form} onChange={(next) => setForm(next as Form)}>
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
        {asking ? (
          <Guard text={t("apps.key.lose")} back={() => ask(false)} onClose={close} />
        ) : silent ? (
          <>
            <Fault role="alert">{t("apps.state.down")}</Fault>
            <Button variant="outline" onPress={() => void check.refetch()}>
              {t("apps.do.again")}
            </Button>
            <Button variant="outline" onPress={close}>
              {t("apps.do.done")}
            </Button>
          </>
        ) : (
          <>
            <Live came={came} />
            <Button variant="outline" onPress={close}>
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
