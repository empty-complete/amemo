// What stands on the page «Приложения» and which of its windows is open: the answers of the service, what was pressed
// in this visit (visit.ts) and who asks for access. One for the page and one for the window of the first launch.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { chatName } from "../../ui/format";
import {
  type CloudAccess,
  type CloudSignIn,
  cloudAccess,
  cloudGrants,
  cloudSignIns,
  POLL,
  useAskAway,
} from "../cloud/api";
import type { Choice } from "../rights/rights";
import { failed, remark } from "../write/submitQueue";
import { CONNECTIONS, type Place, useConnections } from "./connections";
import { movedKeys } from "./moved";
import { type Around, siteOf } from "./view";
import { useVisit, visit } from "./visit";

/** What is typed in «Другое приложение». */
export interface KeyForm {
  name: string;
  outside: boolean;
  choices: Choice[];
  /** The access a restored copy has switched off: the new key takes its place. */
  replaces?: string;
}
/** The open window. */
export type Shown =
  | { what: "ask"; id: string }
  /** site: null — only the address is asked for. */
  | { what: "site"; site: string | null }
  /** command — what takes the entry of a distribution away, when the press could not. */
  | { what: "step"; id: string; command?: string }
  | { what: "replace"; id: string }
  | { what: "crystals"; who: string; name: string }
  /** back — the window that waits for the address. */
  | { what: "address"; back?: Shown }
  /** go — all is typed and was pressed: the key is made as soon as there is an address. */
  | { what: "key"; form?: KeyForm; go?: boolean }
  | { what: "off"; id: string };

/** Only a request younger than this can be let in; the service answers an older one with a refusal. */
const FRESH = 120;
export const tooOld = (r: CloudSignIn) => r.age_seconds > FRESH && !r.approved;
/** Its name is what it calls itself, and nothing proves it. */
export const isOdd = (r: CloudSignIn) => !r.known || r.name_unverified;
/** Who asks: a known site by its name, another one by its address. */
export const askerOf = (r: CloudSignIn) => chatName(r.redirect_host);

/** Until when amemo lets a sign-in begin; 0 — it does not. */
const signInUntil = (s: CloudAccess | null | undefined): number =>
  s?.enabled && s.window_until ? Date.parse(s.window_until) : 0;

/** It turns when a wait for a site runs out; until — the wait for any sign-in. */
function useNow(waits: ReadonlyMap<string, number>, until: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const left = [...waits.values(), until].filter((x) => x > now);
    if (!left.length) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(...left) - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [waits, until, now]);
  return now;
}

/** The site of a place whose access was taken away stands as one that was never let in; a key and a sign-in go. */
const without = (places: Place[], gone: ReadonlySet<string>): Place[] =>
  places.flatMap((p): Place[] => {
    if (!gone.has(p.id)) return [p];
    if (p.kind !== "site") return [];
    return [{ ...p, state: "not_connected", reason: null, note: null, last_seen: null, grants: [] }];
  });

export function useAppsState() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const seen = useVisit();
  const list = useConnections(true, true);
  const away = useAskAway();
  const cloud = useQuery({
    ...cloudAccess,
    refetchOnMount: "always",
    refetchInterval: (query) => (query.state.data?.enabled ? POLL : false),
    refetchIntervalInBackground: away,
  }).data;
  const on = !!cloud?.enabled;
  const until = signInUntil(cloud);
  const now = useNow(seen.waits, until);
  // its answer also says with what rights a new app begins, so it is asked for while the address is closed too
  const asks = useQuery({
    ...cloudSignIns,
    enabled: !!cloud,
    refetchOnMount: "always",
    refetchInterval: on ? POLL : false,
  });
  const grants = useQuery({ ...cloudGrants, enabled: !!cloud }).data;
  const [shown, show] = useState<Shown | null>(null);
  const [turned, setTurned] = useState<Readonly<Record<string, boolean>>>({});
  const turn = useCallback((id: string, open: boolean) => setTurned((was) => ({ ...was, [id]: open })), []);

  const known = asks.data?.requests;
  // the newest first: an older one from the same site is usually a try that was given up
  const requests = useMemo(() => (on ? [...(known ?? [])].reverse() : []), [on, known]);
  const families = useMemo(
    () => (list.data?.families ?? []).map((f) => ({ ...f, places: without(f.places, seen.gone) })),
    [list.data, seen.gone],
  );
  const places = useMemo(() => families.flatMap((f) => f.places), [families]);
  const asking = useMemo(
    () => new Set(requests.filter((r) => !tooOld(r)).flatMap((r) => siteOf(r.redirect_host) ?? [])),
    [requests],
  );
  const lang = i18n.language;
  const around: Around = { visit: seen, asking, moved: movedKeys.among(places), now, lang };

  const refresh = useCallback(async () => {
    const keys = [CONNECTIONS, ["cloud-access"], ["rights-agents"]];
    await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));
  }, [client]);
  /** A request that was turned down is not there any more. */
  const forget = useCallback(
    (id: string) =>
      client.setQueryData(
        cloudSignIns.queryKey,
        (was) => was && { ...was, requests: was.requests.filter((r) => r.id !== id) },
      ),
    [client],
  );
  /** The answer of a press about the address says its row anew. */
  const put = useCallback(
    (next: CloudAccess) => {
      // a question that is still on its way was asked before the press
      void client.cancelQueries({ queryKey: cloudAccess.queryKey, exact: true });
      client.setQueryData(cloudAccess.queryKey, next);
      return next;
    },
    [client],
  );

  // the address has come or gone, an app was let in or has left: the places are read again
  const mark = cloud && [cloud.enabled, cloud.state, cloud.connector_url, cloud.grants].join(" ");
  const last = useRef(mark);
  useEffect(() => {
    if (last.current !== undefined && last.current !== mark)
      for (const queryKey of [CONNECTIONS, cloudGrants.queryKey, ["rights-agents"]])
        void client.invalidateQueries({ queryKey });
    last.current = mark;
  }, [mark, client]);

  // the site that was waited for asks already, or has come; or nobody is let in any more: the first app that is allowed
  // ends the waiting for all, and so does the address when it closes
  const shut = !!cloud && !until;
  useEffect(() => {
    for (const site of seen.waits.keys())
      if (asking.has(site) || places.some((p) => p.id === site && p.state === "connected"))
        visit.stopWaiting(site);
      else if (shut) visit.lapse(site);
  }, [seen.waits, asking, places, shut]);

  // a sign-in that was let in is asked for no more: its code was typed, or nobody typed it. Its new access says which
  const told = useRef(new Set<string>());
  const readAt = asks.dataUpdatedAt;
  useEffect(() => {
    if (!known) return;
    for (const [id, { at }] of seen.codes) {
      if (readAt <= at || told.current.has(id) || known.some((r) => r.id === id)) continue;
      told.current.add(id);
      client.fetchQuery({ ...cloudGrants, staleTime: 0 }).then(
        (all) => {
          const made = all.find((g) => g.request_id === id);
          visit.end(id, !!made);
          visit.noCode(id);
          const host = made?.redirect_host ?? "";
          const site = siteOf(host);
          const name = site ? t(`apps.name.${site}`) : chatName(host);
          if (made) remark(t("apps.said.connected", { name }));
          else failed(t("apps.said.not_come"));
          void refresh();
        },
        // no answer: the next list of requests asks again
        () => told.current.delete(id),
      );
    }
  }, [known, readAt, seen.codes, client, refresh, t]);

  // the window goes with the request it shows
  const lost = shown?.what === "ask" && !!known && !requests.some((r) => r.id === shown.id);
  useEffect(() => {
    if (lost) show(null);
  }, [lost]);
  useEffect(() => () => visit.leave(), []);

  // the row of a site or the request itself says it better
  const itself = requests.some((r) => !tooOld(r)) || [...seen.waits.values()].some((x) => x > now);

  return {
    list,
    families,
    places,
    /** null — this amemo has no access over the internet. */
    cloud,
    /** Until when a site without a row of its own is waited for. */
    guest: until > now && !itself ? until : null,
    grants,
    requests,
    /** What an app gets if the person changes nothing. */
    proposal: asks.data?.rights,
    around,
    shown,
    show,
    turned,
    turn,
    put,
    forget,
    refresh,
  };
}
export type AppsState = ReturnType<typeof useAppsState>;
