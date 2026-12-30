// «Claude Cloud», «ChatGPT Cloud»: the way to a site in numbered steps. The address on the internet (opening.tsx), the
// page of the site, the rights it gets, the code. × only closes the window, the waiting goes on in the row; «Отмена»
// gives the whole thing up. site: null — the address alone, asked for by its row.
import { Button } from "@heroui/react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { formatTime } from "../../ui/format";
import { Window, WindowFoot } from "../../ui/Window";
import {
  addressPending,
  CHATGPT_PAGE,
  claudeLink,
  openCloudWindow,
  startCloud,
  stopCloud,
} from "../cloud/api";
import { remark } from "../write/submitQueue";
import { Code, Give, useChoices } from "./Ask";
import { useApps } from "./apps";
import { copy, copyLink, openPage } from "./clipboard";
import { addressReady, Out, Quiet, type Step, Steps, useOpening, whyClosed } from "./opening";
import { tooOld } from "./state";
import { appOfSite, siteOf } from "./view";
import { visit } from "./visit";

type Trouble = { bad: string; why?: string };

// × keeps the attempt alive. Cancel or a newer attempt may come from a reopened window.
let chatGPTAttempt: AbortController | undefined;

function cancelChatGPT() {
  chatGPTAttempt?.abort();
  chatGPTAttempt = undefined;
}

function beginChatGPT() {
  cancelChatGPT();
  chatGPTAttempt = new AbortController();
  return chatGPTAttempt.signal;
}

export function SiteWindow({ site, onClose }: { site: string | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { cloud, grants, requests, around, show, put, deeds } = useApps();
  const gpt = site === "chatgpt";
  const begin = gpt ? beginChatGPT : undefined;
  const name = site ? appOfSite(site) : "";
  // with an address there already the steps of Tailscale are not shown
  const [short] = useState(() => addressReady(cloud) || (!!cloud?.own_address && !!cloud.address));
  const [asked, setAsked] = useState<string | null>(null);
  const [trouble, setTrouble] = useState<Trouble | "copy" | null>(null);
  const [busy, setBusy] = useState(false);
  const guard = useChoices(onClose);

  const cancel = () => {
    if (gpt) cancelChatGPT();
    onClose();
    if (site) {
      visit.stopWaiting(site);
      visit.forget(site);
    }
    // the address was on its way for this site alone
    const used = grants?.some((g) => (g.kind === "sign_in" || g.outside) && !g.outdated);
    if (addressPending(cloud) && !used) stopCloud().then(put, deeds.refused);
  };
  const opening = useOpening(cancel, () => show({ what: "address", back: { what: "site", site } }), begin);

  const request = requests.find((r) => siteOf(r.redirect_host) === site && !tooOld(r));
  if (request && request.id !== asked) setAsked(request.id);
  const code = asked ? around.visit.codes.get(asked)?.code : undefined;
  const done = !!asked && around.visit.ends.get(asked) === true;

  const alone = site === null && opening.ready;
  useEffect(() => {
    if (alone) onClose();
  }, [alone, onClose]);

  const connecting = gpt && busy;
  const until = site && !connecting ? around.visit.waits.get(site) : undefined;
  const late = until !== undefined && around.now >= until;
  const waits = until !== undefined && !late;
  const copyFailed = trouble === "copy";

  const add = async () => {
    const signal = begin?.();
    const current = () => !signal?.aborted;
    setTrouble(null);
    setBusy(true);
    try {
      const now = addressReady(cloud) ? cloud : await startCloud(signal);
      if (!current()) return;
      if (now !== cloud) put(now);
      if (!addressReady(now)) {
        const { key, port } = whyClosed(now);
        setTrouble({ bad: t("apps.site.no_address"), why: t(key, { port }) });
        return;
      }
      const url = now.connector_url ?? "";
      // The write cannot be undone. Check the attempt before even announcing success.
      if (gpt) {
        try {
          await navigator.clipboard.writeText(url);
        } catch {
          if (current()) setTrouble("copy");
          return;
        }
        if (!current()) return;
        // The old wait might have expired during the copy. Retire it from the row as well.
        const previous = visit.now().waits.get(site);
        if (previous !== undefined && previous <= Date.now()) visit.stopWaiting(site);
        remark(t("apps.said.address"));
      }
      openPage(gpt ? CHATGPT_PAGE : claudeLink(url));
      const open = await openCloudWindow(signal);
      // The service may already have opened its shared window. Never revive a cancelled site's wait.
      if (!current()) return;
      put(open);
      if (site && open.window_until) visit.wait(site, Date.parse(open.window_until));
    } catch (e) {
      if (current()) setTrouble({ bad: errorText(e, t("region.offline")) });
    } finally {
      if (current()) {
        if (gpt) chatGPTAttempt = undefined;
        setBusy(false);
      }
    }
  };

  const close = (open: boolean) => !open && guard.close();
  const refuse = () => {
    if (gpt) cancelChatGPT();
    onClose();
    if (request) void deeds.refuse(request);
  };
  if (site && request && !code)
    return (
      <Window className="modal appwin" title={t("apps.ask.title", { name })} onOpenChange={close}>
        <Give key={request.id} request={request} refuse={refuse} guard={guard} />
      </Window>
    );

  const word = gpt ? "add_gpt" : "add_claude";
  // Keep the AM or PM with the rest of the deadline.
  const time =
    until === undefined
      ? ""
      : formatTime(new Date(until).toISOString(), i18n.language).replace(/\s/g, "\u00a0");
  const last: Step = code
    ? { name: t("apps.ask.code"), sub: t("apps.ask.secret"), control: <Code code={code} /> }
    : { name: t("apps.site.ask") };
  const steps: Step[] = [
    ...(short ? [] : opening.steps),
    ...(site
      ? [
          {
            name: connecting || copyFailed ? t("apps.mcp.name") : t(`apps.site.${word}`),
            sub: connecting
              ? t("apps.state.connecting")
              : waits
                ? t(`apps.site.${word}_wait`, { time })
                : t(`apps.site.${word}_sub`),
          },
          last,
        ]
      : []),
  ];
  const way = !short && opening.step < 2;
  const at = done || alone ? steps.length : code ? steps.length - 1 : way ? opening.step : steps.length - 2;
  const wrong: Trouble | null = copyFailed
    ? { bad: t("apps.site.copy_failed") }
    : (trouble ?? (late ? { bad: t("apps.state.late", { name }) } : null));
  const state: Partial<Trouble> & { waits: boolean } =
    done || code ? { waits: !done } : way ? opening : { waits, ...wrong };

  const link = cloud?.connector_url;
  const adding = (
    <>
      {link && (waits || late) && !copyFailed && (
        <Quiet onPress={() => void (gpt ? copy(link, t("apps.said.address")) : copyLink(claudeLink(link)))}>
          {t(gpt ? "apps.site.copy_address" : "apps.site.copy_link")}
        </Quiet>
      )}
      <Button variant="outline" onPress={cancel}>
        {t("apps.do.cancel")}
      </Button>
      {wrong ? (
        <Button autoFocus={copyFailed} isPending={busy} onPress={() => void add()}>
          {t("apps.do.again")}
        </Button>
      ) : (
        <Out isPending={busy} onPress={() => void add()}>
          {t(`apps.site.${word}_do`)}
        </Out>
      )}
    </>
  );
  return (
    <Window
      className="modal appwin"
      title={t(site ? `apps.name.${site}` : "apps.mcp.name")}
      onOpenChange={close}
    >
      <Steps steps={steps} now={at} waits={state.waits} bad={state.bad} why={state.why} />
      <WindowFoot>
        {done ? (
          <Button onPress={onClose}>{t("apps.do.done")}</Button>
        ) : code ? (
          <Button variant="outline" onPress={refuse}>
            {t("apps.do.cancel")}
          </Button>
        ) : way ? (
          opening.foot
        ) : (
          adding
        )}
      </WindowFoot>
    </Window>
  );
}
