// The way to an address on the internet, the same for a site and for a key: sign in to Tailscale, allow the address,
// wait until it is there. Every page of the browser opens by a press of its own.
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { addressPending, CHECKING, type CloudAccess, detailKey, policyPage, startCloud } from "../cloud/api";
import { Fault } from "../settings/Row";
import { useApps } from "./apps";
import { copyLink, openPage } from "./clipboard";

export interface Step {
  name: string;
  /** Behind the mark after the name, once the step is reached. */
  info?: string;
  /** The line under the name of the present step. */
  sub?: string;
  control?: ReactNode;
}

/** The steps, all at once: the done ones with a tick, the present one with its line. A wheel stands in the place of
 * its number while amemo or the browser is at work. */
export function Steps({
  steps,
  now,
  waits,
  bad,
  why,
}: {
  steps: Step[];
  now: number;
  waits?: boolean;
  bad?: string;
  why?: string;
}) {
  return (
    <ol className="apps__steps">
      {steps.map((step, i) => (
        <li
          key={step.name}
          className="apps__step"
          data-is={i < now ? "done" : i === now ? "now" : "next"}
          aria-current={i === now ? "step" : undefined}
        >
          <span className="apps__num">
            {i < now ? (
              <Icon name="tick" />
            ) : i === now && waits && !bad ? (
              <span className="setwheel" aria-hidden="true" />
            ) : (
              i + 1
            )}
          </span>
          <div className="apps__stept">
            <div className="apps__stepn">
              <span>{step.name}</span>
              {step.info && i <= now && <InfoTip>{step.info}</InfoTip>}
            </div>
            {i === now &&
              (bad ? (
                <Fault role="alert" why={why}>
                  {bad}
                </Fault>
              ) : (
                <div className="apps__steps2" role="status">
                  {step.sub}
                </div>
              ))}
          </div>
          {i === now && step.control}
        </li>
      ))}
    </ol>
  );
}

/** Why there is no address, in the words of the page. */
const WHY: Record<string, string> = { lost: "down", no_address: "no_public", not_shipped: "no_public" };
const KNOWN = [
  "not_answering",
  "port_busy",
  "damaged",
  "stopped",
  "port_off",
  "port_same",
  "not_finished",
  "no_public",
  "no_tailscale",
  "new_computer",
  "down",
];
export function whyClosed(s: CloudAccess): { key: string; port: number | null } {
  const code = detailKey(s.detail);
  const key = WHY[code] ?? code;
  return { key: `apps.why.${KNOWN.includes(key) ? key : "unknown"}`, port: s.cloud_port ?? null };
}

type Ready = CloudAccess & { state: "on"; connector_url: string };
export const addressReady = (s: CloudAccess | null | undefined): s is Ready =>
  s?.state === "on" && !!s.connector_url;

/** The page the address waits for: 0 — of the sign-in, 1 — of the permission. */
const pageOf = (s: CloudAccess | null | undefined) =>
  s?.enabled && s.action_url && (s.state === "needs_sign_in" || s.state === "needs_approval")
    ? { step: s.state === "needs_sign_in" ? 0 : 1, url: s.action_url }
    : null;

/** cancel gives up the whole attempt. own opens «Свой адрес». A caller can give each start its own signal. */
export function useOpening(cancel: () => void, own: () => void, begin?: () => AbortSignal) {
  const { t } = useTranslation();
  const { cloud: s, put } = useApps();
  const page = pageOf(s);
  const checked = s?.state === "starting" && s.detail === CHECKING;
  const stage = addressReady(s) ? 2 : page?.step === 1 || checked ? 1 : 0;
  // a step that was done does not come back: the helper starts anew before it says what it waits for
  const [reached, reach] = useState(stage);
  if (stage > reached) reach(stage);
  const step = Math.max(stage, reached);
  // what is left of an earlier try is no answer to a press that was not made yet
  const [pressed, setPressed] = useState(() => addressPending(s));
  const [wanted, want] = useState<number | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: (signal: AbortSignal | undefined) => startCloud(signal),
    onSuccess: (answer, signal) => {
      if (signal?.aborted) return;
      put(answer);
      setPressed(true);
    },
    onError: (_, signal) => {
      if (!signal?.aborted) want(null);
    },
  });

  const url = page?.url;
  const at = page?.step;
  const signal = start.variables;
  useEffect(() => {
    if (wanted === null || !url || signal?.aborted) return;
    want(null);
    // signed in already: the permission is a step of its own
    if (at !== wanted) return;
    setOpened(url);
    openPage(url);
  }, [wanted, url, at, signal]);

  const go = () => {
    if (page) {
      setPressed(true);
      setOpened(page.url);
      openPage(page.url);
      return;
    }
    want(step);
    start.mutate(begin?.());
  };

  // Only [Try again] on the refusal itself keeps that step while the helper starts.
  const retrying = start.isPending && wanted === null;
  const policy = s && (pressed || s.enabled) && (!start.isPending || retrying) ? policyPage(s) : null;
  const shut = pressed && !start.isPending && (s?.state === "off" || s?.state === "error");
  const forbidden = !!policy && (policy.only || shut || retrying);
  const error = signal?.aborted ? null : start.error;
  const bad = error
    ? errorText(error, t("region.offline"))
    : forbidden
      ? t("apps.site.forbidden")
      : shut
        ? t("apps.site.no_address")
        : undefined;
  const closed = s && whyClosed(s);
  const why = error
    ? undefined
    : forbidden
      ? t("apps.site.forbidden_why", { again: t("apps.do.again") })
      : shut && closed
        ? t(closed.key, { port: closed.port })
        : undefined;
  const awaits = opened !== null && opened === url;
  const getting = !bad && step === 1 && !page && (checked || pressed);
  // what holds the wait, when the helper says so
  const held = s?.enabled && ["new_computer", "no_tailscale"].includes(detailKey(s.detail)) && closed;

  const steps: Step[] = [
    {
      name: t("apps.site.sign"),
      info: t("apps.site.sign_info"),
      sub: held ? t(held.key) : t(awaits ? "apps.site.back" : "apps.site.sign_sub"),
    },
    {
      name: t("apps.site.allow"),
      sub: held
        ? t(held.key)
        : t(getting ? "apps.site.getting" : awaits ? "apps.site.back" : "apps.site.allow_sub"),
    },
  ];

  if (forbidden && policy) {
    const foot = (
      <>
        {addressPending(s) && (
          <Button variant="outline" onPress={cancel}>
            {t("apps.do.cancel")}
          </Button>
        )}
        <Button
          variant="outline"
          isPending={start.isPending}
          onPress={() => {
            want(null);
            start.mutate(begin?.());
          }}
        >
          {t("apps.do.again")}
        </Button>
        <Out onPress={() => openPage(policy.url)}>{t("apps.site.policy")}</Out>
      </>
    );
    return { ready: false, step: 1, steps, waits: false, bad, why, foot };
  }
  const link = policy ? (
    <Quiet onPress={() => openPage(policy.url)}>{t("apps.site.policy")}</Quiet>
  ) : awaits ? (
    <Quiet onPress={() => void copyLink(url ?? "")}>{t("apps.site.copy_link")}</Quiet>
  ) : (
    step === 0 && !shut && <Quiet onPress={own}>{t("apps.mcp.own")}</Quiet>
  );
  const main = bad ? (
    <Button onPress={go}>{t("apps.do.again")}</Button>
  ) : (
    !getting && (
      <Out isPending={start.isPending || wanted !== null} onPress={go}>
        {t(step === 0 ? "apps.site.sign_do" : "apps.site.allow_do")}
      </Out>
    )
  );
  const foot = (
    <>
      {link}
      <Button variant="outline" onPress={cancel}>
        {t("apps.do.cancel")}
      </Button>
      {main}
    </>
  );
  const waits = getting || awaits || start.isPending || wanted !== null;
  /** ready — there is an address. */
  return { ready: stage === 2, step, steps, waits, bad, why, foot };
}

/** A quiet link at the left of the foot. */
export function Quiet({ onPress, children }: { onPress: () => void; children: ReactNode }) {
  return (
    <button type="button" className="apps__link" onClick={onPress}>
      {children}
    </button>
  );
}

/** The filled button that opens a page of the browser. */
export function Out({
  onPress,
  isPending,
  children,
}: {
  onPress: () => void;
  isPending?: boolean;
  children: ReactNode;
}) {
  return (
    <Button autoFocus isPending={isPending} onPress={onPress}>
      <Icon name="external" />
      {children}
    </Button>
  );
}
