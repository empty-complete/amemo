// What the buttons and «…» of «Приложения» do. What came of a press stands in its row; a message says only what the
// row does not. A press that cannot be taken back asks first (OffWindow), the others are done at once.
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import {
  type CloudAccess,
  type CloudSignIn,
  openCloudWindow,
  refuseSignIn,
  revokeGrant,
  setCloudAddress,
  startCloud,
  stopCloud,
} from "../cloud/api";
import { enqueue, failed, hush, remark, say } from "../write/submitQueue";
import { copy, openPage } from "./clipboard";
import { type Place, useConnectionCalls } from "./connections";
import { movedKeys } from "./moved";
import { type AppsState, askerOf } from "./state";
import { type Deed, type Entry, fullName, holders, isProgramPlace, nameOf, siteOf, viewOf } from "./view";
import { visit } from "./visit";

/** The message of a place: a new press on the place takes it away. */
const line = (id: string) => `apps ${id}`;
const ADDRESS = "address";

/** Whether a window may come by itself: not over a menu, and not over what somebody types. */
const idle = () =>
  !document.querySelector('[role="menu"], [role="listbox"]') &&
  !document.activeElement?.matches("input, textarea, [contenteditable]");

export function useDeeds(state: AppsState) {
  const { t } = useTranslation();
  const calls = useConnectionCalls();
  // an answer comes later than the press: what stands on the page by then
  const live = useRef(state);
  live.current = state;
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  return useMemo(() => {
    const { show, turn, put, refresh } = live.current;
    const refused = (e: unknown) => failed(errorText(e, t("region.offline")));
    const guard = async (ask: () => Promise<void>) => {
      try {
        await ask();
      } catch (e) {
        refused(e);
      }
    };

    const connect = (p: Place) => {
      hush(line(p.id));
      visit.press([p.id]);
      return guard(async () => {
        await calls.connect(p.id);
      });
    };

    /** The steps of a site; null — of the address alone. Without the helper of Tailscale an address is one's own. */
    const site = (id: string | null) => {
      const { cloud } = live.current;
      if (id) visit.press([id]);
      const steps = { what: "site", site: id } as const;
      const reach = cloud?.one_button || (cloud?.own_address && cloud.address);
      show(reach ? steps : { what: "address", back: steps });
    };

    const open = () =>
      guard(async () => {
        const now = put(await startCloud());
        if (!now.enabled) failed(t("apps.site.no_address"));
      });

    /** The address as it was, and whether it was open. */
    const restore = async (was: CloudAccess) => {
      const next = put(await setCloudAddress(was.own_address ? was.address : null));
      if (next.enabled !== was.enabled) put(await (was.enabled ? startCloud() : stopCloud()));
    };

    /** The address changed: what leads to the earlier one says so, and the change can be taken back at once. */
    const moved = (was: CloudAccess) => {
      const keys = live.current.places.filter((p) => p.kind === "key" && p.outside && p.state !== "restored");
      const ids = keys.map((p) => p.id);
      movedKeys.add(ids);
      void refresh();
      if (!was.address) return;
      const back = () =>
        guard(async () => {
          await restore(was);
          movedKeys.drop(ids);
          await refresh();
        });
      say(line(ADDRESS), t("apps.state.moved"), t("apps.do.undo"), () => void back());
    };

    const press = (p: Place, deed: Deed) => {
      switch (deed) {
        case "connect":
          return void connect(p);
        case "site":
          return site(p.id);
        case "open":
          return void open();
        case "address": {
          // A moved key still works. Only the address in the app needs changing.
          const url = live.current.cloud?.connector_url;
          return url ? void copy(url, t("apps.said.address")) : site(null);
        }
        case "step":
        case "replace":
          visit.press([p.id]);
          return show({ what: deed, id: p.id });
        case "link":
          visit.take(p.id);
          return openPage(p.step?.text ?? "");
        case "renew": {
          const [replaces] = p.grants;
          return show({ what: "key", form: { name: p.name, outside: p.outside, choices: [], replaces } });
        }
      }
    };

    const off = (p: Place) => {
      if (!isProgramPlace(p)) return show({ what: "off", id: p.id });
      const name = fullName(t, p);
      return void guard(async () => {
        const done = await calls.disconnect(p.id);
        visit.forget(p.id);
        if (done?.left === "command" && done.command) show({ what: "step", id: p.id, command: done.command });
        else if (done && !done.ok) failed(t("apps.said.not_off", { name }));
        else say(line(p.id), t("apps.said.off", { name }), t("apps.do.undo"), () => void connect(p));
      });
    };

    /** Nobody has come with it yet: it goes without a question, for good when the line with the way back has gone. */
    const remove = (p: Place) => {
      visit.stopWaiting(p.id);
      if (!p.grants.length) return;
      visit.hide(p.id);
      const toast = t("apps.said.removed", { name: nameOf(t, p) });
      enqueue({
        label: toast,
        what: toast,
        kind: "",
        about: [line(p.id)],
        body: { proposals: [], links: [] },
        toast,
        button: t("apps.do.undo"),
        run: async (keepalive) => {
          try {
            for (const id of p.grants) await revokeGrant(id, keepalive);
            await refresh();
          } finally {
            visit.unhide(p.id);
          }
        },
        onUndo: () => visit.unhide(p.id),
      });
    };

    const check = (p: Place) =>
      guard(async () => {
        const { ok, reason } = await calls.check(p.id);
        const said = t(`apps.check.${ok ? "ok" : reason === "ok" ? "failed" : reason}`, {
          name: fullName(t, p),
        });
        if (ok) remark(said);
        else failed(said);
      });

    /** id — wsl:NAME. */
    const look = (id: string) =>
      guard(async () => {
        const { found, reason } = await calls.look(id);
        visit.shut(id, reason);
        if (found.length) {
          for (const p of found) turn(p.program === "codex" ? "chatgpt" : "claude", true);
          remark(t("apps.found", { name: found.map((p) => fullName(t, p)).join(", ") }));
        } else if (!reason) remark(t("apps.found_none"));
      });

    const run = (p: Place, entry: Entry, grant?: { id: string; day: string }) => {
      switch (entry) {
        case "check":
          return void check(p);
        case "look":
          return void look(`wsl:${p.where}`);
        case "off":
          return off(p);
        case "remove":
          return remove(p);
        case "crystals": {
          const name = p.kind === "wsl" ? p.name : nameOf(t, p);
          const who = grant ? `grant:${grant.id}` : holders(p)[0];
          return who && show({ what: "crystals", who, name: grant ? `${name}, ${grant.day}` : name });
        }
      }
    };
    /** The programs of a family, those of its sleeping distributions among them; its site opens its own steps last:
     * an address on the internet needs a press of its own. */
    const connectAll = (family: "claude" | "chatgpt") => {
      const { families, around } = live.current;
      const of = (id: string) => families.find((f) => f.id === id)?.places ?? [];
      const loose = of(family).filter((p) => viewOf(t, p, around).loose);
      const asleep = of("wsl").filter((p) => !p.reason);
      const ids = [...loose.filter(isProgramPlace), ...asleep].map((p) => p.id);
      turn(family, true);
      visit.press(ids);
      return guard(async () => {
        const results = await calls.connectAll(family, ids);
        // a program that was found in a distribution just now was pressed as well
        visit.press(results.map((r) => r.program));
        for (const r of results) if (r.program.startsWith("wsl:")) visit.shut(r.program, r.code);
        const last = loose.find((p) => p.kind === "site");
        if (last && here.current && !live.current.shown && idle()) site(last.id);
      });
    };

    /** The sign-in is turned down, let in already or not. quiet — it was too old, and the app sees nothing as before. */
    const refuse = (r: CloudSignIn, quiet = false) =>
      guard(async () => {
        try {
          await refuseSignIn(r.id);
        } catch (e) {
          // it has run out by itself
          if (!(e instanceof ApiError && e.status === 404)) throw e;
        }
        live.current.forget(r.id);
        const id = siteOf(r.redirect_host);
        if (id) visit.stopWaiting(id);
        if (!quiet) remark(t("apps.said.refused", { name: askerOf(r) }));
        await refresh();
      });

    /** The copy of «Адрес MCP»: another site gets it, and a site is let in only while amemo waits for a sign-in. */
    const share = (url: string) =>
      guard(async () => {
        await copy(url, t("apps.said.address"));
        put(await openCloudWindow());
      });

    /** «Закрыть» of «Адрес MCP». */
    const close = () =>
      guard(async () => {
        put(await stopCloud());
        say(line(ADDRESS), t("apps.state.closed"), t("apps.do.open"), () => void open());
      });

    /** From an address of one's own back to the one of Tailscale. */
    const tailscale = () =>
      guard(async () => {
        const was = live.current.cloud;
        if (!was) return;
        put(await setCloudAddress(null));
        // the earlier address is closed by now: whatever comes of the new one, it can be taken back
        await open();
        moved(was);
      });

    return {
      press,
      run,
      site,
      look,
      connectAll,
      refuse,
      open,
      share,
      close,
      tailscale,
      moved,
      restore,
      refused,
    };
  }, [t, calls]);
}
export type Deeds = ReturnType<typeof useDeeds>;
