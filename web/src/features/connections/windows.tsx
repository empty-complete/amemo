// The small windows of «Приложения»: one step by hand, two entries of amemo, an address of one's own, the question
// before an access is taken away.
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { InfoTip } from "../../ui/InfoTip";
import { Window, WindowFoot } from "../../ui/Window";
import { revokeGrant, setCloudAddress, startCloud, stopCloud } from "../cloud/api";
import { RightsList } from "../rights/RightsList";
import { isProgram, useNoticeSeen } from "../rights/rights";
import { failed, remark } from "../write/submitQueue";
import { useApps } from "./apps";
import { Copy } from "./Copy";
import { type Place, useConnectionCalls } from "./connections";
import { Guard, useLoss } from "./Guard";
import { Live } from "./KeyWindow";
import { addressReady } from "./opening";
import type { Shown } from "./state";
import { appOfSite, fullName, nameOf } from "./view";
import { visit } from "./visit";

/** «Нужен один шаг»: the text to paste, and whether the program has come. command — it takes the entry away. */
export function StepWindow({
  place: p,
  command,
  onClose,
}: {
  place: Place;
  command?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  // the text stays while the window does: once the program has come the place has no step any more
  const [step] = useState(p.step);
  const paste = !command && step?.kind === "paste";
  const [copied, setCopied] = useState(false);
  const came = p.state === "connected";
  const close = () => {
    // nothing was copied: the row is [Подключить] again
    if (!command && !copied && !came) visit.forget(p.id);
    onClose();
  };
  return (
    <Window className="modal appwin" title={fullName(t, p)} onOpenChange={(open) => !open && close()}>
      <p className="apps__say">
        {paste ? t("apps.step.paste", { file: step.file }) : t("apps.step.command", { where: p.where })}
      </p>
      <Copy
        block
        autoFocus
        value={command ?? step?.text ?? ""}
        what={t(paste ? "apps.step.the_text" : "apps.step.the_command")}
        onCopied={() => {
          setCopied(true);
          if (!command) visit.take(p.id);
        }}
      />
      <WindowFoot>
        {!command && <Live came={came} />}
        <Button variant="outline" onPress={close}>
          {t("apps.do.done")}
        </Button>
      </WindowFoot>
    </Window>
  );
}

/** «Заменить настройку amemo?»: both texts as they are written. */
export function ReplaceWindow({ place: p, onClose }: { place: Place; onClose: () => void }) {
  const { t } = useTranslation();
  const calls = useConnectionCalls();
  const [conflict] = useState(p.conflict);
  const keep = () => {
    visit.forget(p.id);
    onClose();
  };
  const replace = useMutation({
    mutationFn: () => calls.replace(p.id, conflict?.hash ?? ""),
    onSuccess: (done) => {
      // refused: the row says why, among others that the entry has changed since it was read here
      if (done?.ok) remark(t("apps.said.replaced"));
      onClose();
    },
    onError: (e) => {
      failed(errorText(e, t("region.offline")));
      onClose();
    },
  });
  return (
    <Window
      className="modal appwin"
      title={t("apps.twice.title")}
      busy={replace.isPending}
      onOpenChange={(open) => !open && keep()}
    >
      <div className="apps__pair">
        <h3>{t("apps.twice.now")}</h3>
        <pre>{conflict?.theirs}</pre>
        <h3>{t("apps.twice.then")}</h3>
        <pre>{conflict?.ours}</pre>
      </div>
      <WindowFoot>
        <Button
          variant="outline"
          isDisabled={replace.isPending}
          onPress={() => {
            keep();
            remark(t("apps.said.kept"));
          }}
        >
          {t("apps.twice.keep")}
        </Button>
        <Button autoFocus isPending={replace.isPending} onPress={() => replace.mutate()}>
          {t("apps.twice.replace")}
          {replace.isPending && <span className="setwheel" aria-hidden="true" />}
        </Button>
      </WindowFoot>
    </Window>
  );
}

/** «Кристаллы · Claude Code»: every choice is saved at once, the button only closes. */
export function CrystalsWindow({ who, name, onClose }: { who: string; name: string; onClose: () => void }) {
  const { t } = useTranslation();
  useNoticeSeen(isProgram(who));
  return (
    <Window
      className="modal appwin"
      title={t("rights.title", { name })}
      onOpenChange={(open) => !open && onClose()}
    >
      <div className="rights-window">
        <RightsList who={who} />
      </div>
      <WindowFoot>
        <Button variant="outline" onPress={onClose}>
          {t("rights.done")}
        </Button>
      </WindowFoot>
    </Window>
  );
}

/** «Отключить Claude?»: a site comes back only by a new sign-in, a key never. */
export function OffWindow({ place: p, onClose }: { place: Place; onClose: () => void }) {
  const { t } = useTranslation();
  const words = useId();
  const { grants, put, refresh } = useApps();
  const outside = p.kind !== "key" || p.outside;
  const others = grants?.some((g) => (g.kind === "sign_in" || g.outside) && !p.grants.includes(g.id));
  // nobody else comes through the address: it has nothing to be open for
  const last = outside && !!grants && !others;
  const off = useMutation({
    mutationFn: async () => {
      for (const id of p.grants)
        await revokeGrant(id).catch((e: unknown) => {
          // taken away in another window meanwhile
          if (!(e instanceof ApiError && e.status === 404)) throw e;
        });
      if (last) put(await stopCloud());
    },
    onSuccess: () => {
      remark(t("apps.said.off", { name: nameOf(t, p) }));
      onClose();
    },
    onSettled: () => void refresh(),
  });
  const name = p.kind === "site" ? appOfSite(p.id) : nameOf(t, p);
  const text = p.kind === "key" ? "key" : p.id === "claude-web" ? "claude-web" : "site";
  return (
    <Window
      className="modal appwin"
      role="alertdialog"
      title={t("apps.off.title", { name })}
      describedBy={words}
      busy={off.isPending}
      onOpenChange={(open) => !open && onClose()}
    >
      <p id={words}>
        {t(`apps.off.${text}`)} {last ? t("apps.off.address") : p.kind !== "key" && t("apps.off.later")}
      </p>
      {off.error && (
        <p className="fielderr" role="alert">
          {errorText(off.error, t("region.offline"))}
        </p>
      )}
      <WindowFoot>
        <Button autoFocus variant="outline" isDisabled={off.isPending} onPress={onClose}>
          {t("apps.do.cancel")}
        </Button>
        <Button variant="danger" isPending={off.isPending} onPress={() => off.mutate()}>
          {t("apps.do.off")}
          {off.isPending && <span className="setwheel" aria-hidden="true" />}
        </Button>
      </WindowFoot>
    </Window>
  );
}

/** The address as the service takes it: what amemo knows itself nobody types. null — there is no way to use it. */
export function wholeAddress(typed: string): string | null {
  const text = typed.trim();
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    const bare = url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password;
    return url.protocol === "https:" && bare && url.hostname.includes(".") ? url.origin : null;
  } catch {
    return null;
  }
}

/** «Свой адрес». back — the steps of a site or of a key that wait for an address: they go on with this one. */
export function AddressWindow({ back, onClose }: { back?: Shown; onClose: () => void }) {
  const { t } = useTranslation();
  const field = useId();
  const input = useRef<HTMLInputElement>(null);
  const { cloud, put, show, deeds } = useApps();
  const [was] = useState(cloud);
  const own = was?.own_address ? (was.address ?? "") : "";
  const [typed, setTyped] = useState(own);
  const [wrong, setWrong] = useState("");
  const changed = !!typed.trim() && typed !== own;
  // the service has an address that nobody answers at
  const tried = useRef(false);
  const save = useMutation({
    mutationFn: async (address: string) => {
      const next = put(await setCloudAddress(address));
      return next.enabled ? next : put(await startCloud());
    },
    onSuccess: (next) => {
      tried.current = !addressReady(next);
      if (tried.current) return setWrong(t("apps.own.other"));
      if (back) return show(back);
      onClose();
      if (was) deeds.moved(was);
    },
    onError: (e) => {
      const bad = e instanceof ApiError && e.code === "bad_address";
      setWrong(bad ? t("apps.own.bad") : errorText(e, t("region.offline")));
    },
  });
  const press = () => {
    const whole = wholeAddress(typed);
    if (whole) return save.mutate(whole);
    setWrong(t("apps.own.bad"));
    input.current?.focus();
  };
  /** All is as it was before: the address, and whether it was open. */
  const undo = async () => {
    if (!tried.current || !was) return;
    const next = put(await setCloudAddress(was.own_address ? was.address : null));
    if (next.enabled !== was.enabled) put(await (was.enabled ? startCloud() : stopCloud()));
  };
  const leave = () => {
    // the form of a key holds what was typed: it comes back, and the key is not made before it is pressed again
    if (back?.what === "key") show({ ...back, go: false });
    else onClose();
    undo().catch(deeds.refused);
  };
  const guard = useLoss(changed, leave);
  const cancel = () => {
    // the steps with Tailscale are there still
    if (!changed && back?.what === "site" && cloud?.one_button) show(back);
    else guard.close();
  };
  return (
    <Window
      className="modal appwin"
      title={t("apps.mcp.own")}
      busy={save.isPending}
      onOpenChange={(open) => !open && guard.close()}
    >
      <form
        className="settings__row"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && !save.isPending) press();
        }}
      >
        <span className="settings__label">
          <label htmlFor={field}>{t("apps.own.address")}</label>
          {!!cloud?.cloud_port && <InfoTip>{t("apps.own.info", { port: cloud.cloud_port })}</InfoTip>}
        </span>
        <span className="settings__ctl">
          <input
            ref={input}
            id={field}
            className="fld"
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://…"
            value={typed}
            aria-invalid={!!wrong || undefined}
            aria-describedby={wrong ? `${field}-wrong` : undefined}
            onChange={(e) => {
              setTyped(e.target.value);
              setWrong("");
              guard.back();
            }}
          />
          {wrong && (
            <span id={`${field}-wrong`} className="fielderr" role="alert">
              {wrong}
            </span>
          )}
        </span>
        <button type="submit" hidden />
      </form>
      <WindowFoot>
        {guard.asking ? (
          <Guard text={t("apps.own.lose")} back={guard.back} onClose={leave} />
        ) : (
          <>
            <Button variant="outline" isDisabled={save.isPending} onPress={cancel}>
              {t("apps.do.cancel")}
            </Button>
            <Button isPending={save.isPending} isDisabled={!changed} onPress={press}>
              {t("apps.do.save")}
              {save.isPending && <span className="setwheel" aria-hidden="true" />}
            </Button>
          </>
        )}
      </WindowFoot>
    </Window>
  );
}
