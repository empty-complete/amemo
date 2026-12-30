// The typed texts of this browser beyond their pages (land.ts). A closed window left some: they are ended here, or wait
// for the person where others would see them. What nobody answered goes again by itself. Nothing is drawn.
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { auth, useAuthNeeded } from "../../api/auth";
import { q } from "../../api/queries";
import { i18n } from "../../app/i18n";
import { inApp } from "../../app/shell/WindowControls";
import { onTabs } from "../../app/tabs/ownDraft";
import { tabs } from "../../app/tabs/store";
import { tellTroubled } from "../../app/tabs/troubled";
import { sweepDrafts } from "../drafts/deeds";
import { goOn, useWaitingTexts, type WaitingText } from "../drafts/waiting";
import { recordPath } from "../record/ref";
import { linkState, writeGate } from "../team/state";
import { nameOf } from "../team-work/deviation";
import { landWaitingWith, readRecord } from "./afterOwnSaves";
import { sweepMade } from "./asked";
import {
  ASIDE,
  authorOf,
  dropDraft,
  EDIT,
  idOf,
  keyInUse,
  keysOf,
  loadDraft,
  NEW,
  oldTexts,
  onTexts,
  refOf,
} from "./drafts";
import { alone, HAND, livingHands } from "./hands";
import { endText, landText, leadTo, nextTry, onScreen, openWith, tellHeld, tryAgain } from "./land";
import { openText } from "./openText";
import { abandoned, rouse } from "./rest";
import { keptWords, type Session, settle } from "./session";
import { notice, usePending, wayOf } from "./submitQueue";

/** How often texts of windows that are gone are looked for. */
const SWEEP_MS = 120_000;
/** How long a text the person put away is kept, and the address of a record nobody took. */
const ASIDE_MS = 7 * 24 * 3600_000;
/** The texts of 0.1.0a19 were looked for. */
const FOUND = "amemo.session.found";

/** Ends what a window that is gone left typed, and what has ended here but found no way. The answer: their names, once
 * they are saved. */
async function leftovers(qc: QueryClient, by: string): Promise<{ ref: string; title: string }[]> {
  const lives = await livingHands();
  const pages = onTabs();
  const lost = (s: Session) =>
    (s.hand === HAND && s.state === "ended" && !s.silent) ||
    (!lives(s) && ["typing", "ended"].includes(s.state));
  const fresh = keysOf(NEW).map(async (key) => {
    const left = loadDraft(key);
    const s = left?.session;
    // the form of a new record stands on a tab here: it goes on there, as it was left
    if (!s || s.by !== by || wayOf(key) || (pages.includes(key) && s.state !== "ended")) return [];
    if (s.state === "written") dropDraft(key);
    if (!lost(s)) return [];
    const fate = await endText(qc, key, "leave", {}, true);
    const ref = loadDraft(key)?.session?.made;
    if (ref && !pages.includes(key)) dropDraft(key);
    return fate === "written" && ref && !onScreen(key) ? [{ ref, title: nameOf(left) }] : [];
  });
  const saved = keysOf(EDIT).map(async (key) => {
    const left = loadDraft(key);
    const s = left?.session;
    const ref = refOf(key);
    if (!s || s.by !== by || wayOf(idOf(key))) return [];
    if (s.state === "written") {
      const now = await readRecord(qc, ref).catch(() => null);
      if (now) settle(key, now);
      return [];
    }
    if (!lost(s)) return [];
    const fate = await endText(qc, key, "leave", {}, true);
    return fate === "written" && !onScreen(ref) ? [{ ref, title: left.label }] : [];
  });
  return (await Promise.all([...fresh, ...saved])).flat();
}

function sweepAside() {
  for (const key of keysOf(ASIDE)) {
    const kept = loadDraft(key)?.kept;
    // nobody put the others away: one that «Отменить» took back, words of <private>, a text typed in two windows
    if (kept?.as === "removed" && Date.now() - kept.at > ASIDE_MS) dropDraft(key);
  }
}

/** True once in this browser: at the first start after 0.1.0a19. */
function firstStart(): boolean {
  try {
    if (window.localStorage.getItem(FOUND)) return false;
    window.localStorage.setItem(FOUND, "1");
    return true;
  } catch {
    return false;
  }
}

export default function Sessions() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const session = useQuery(q.session());
  const crystals = useQuery(q.crystals());
  const signin = useAuthNeeded();
  const pending = usePending();
  const who = session.data;
  const by = who ? authorOf(who) : "";
  const writes = !!who?.can_write && who.agent.startsWith("person:");
  // after a sign-in whose texts these are is known once the service has said who it is
  const known = session.dataUpdatedAt >= auth.since();
  const ready = writes && crystals.isSuccess && !signin && known;

  const waiting = useWaitingTexts(who ? by : null, false);
  useEffect(() => {
    const closed = (id?: string | null) =>
      !!writeGate(crystals.data?.crystals.find((c) => c.id === id)?.remote).create;
    // it waits for the person and not for the network
    const stands = ({ reason, lost, crystal }: WaitingText) =>
      reason === "rejected" || reason === "apart" || lost || closed(crystal);
    const bad = waiting.filter(stands);
    tellTroubled(bad.filter((x) => !x.key.startsWith(ASIDE)).map((x) => refOf(x.key) || x.key));
  }, [waiting, crystals.data]);
  useEffect(
    () =>
      openWith((ref) => {
        // begun from a field of another text, it opens beside: that text may stand on this very tab
        if (inApp && ref.startsWith(NEW) && loadDraft(ref)?.wanted && openText(router, ref)) return;
        const place = ref.startsWith(NEW) ? goOn({ key: ref }) : null;
        void navigate(place && "search" in place ? { to: "/new", search: place.search } : recordPath(ref));
      }),
    [navigate, router],
  );
  // its tab is closed, or shows another page
  useEffect(
    () =>
      tabs.subscribe(() => {
        for (const key of abandoned()) void endText(qc, key, "leave").then(() => tellHeld(key));
      }),
    [qc],
  );
  // another deed writes the record: what is typed there goes first
  useEffect(
    () =>
      landWaitingWith((id) => {
        for (const key of keysOf(EDIT).filter((x) => idOf(x) === id)) {
          const s = loadDraft(key)?.session;
          if (rouse(key)) void endText(qc, key, "leave", {}, true);
          else if (s?.state === "ended" && s.hand === HAND && !wayOf(id)) void landText(qc, key, {}, true);
        }
      }),
    [qc],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: pending — a text came back without an answer
  useEffect(() => {
    if (!ready) return;
    let timer: ReturnType<typeof setTimeout>;
    const plan = () => {
      clearTimeout(timer);
      const at = nextTry(by);
      if (at !== null) timer = setTimeout(() => tryAgain(qc, by), Math.max(at - Date.now(), 0));
    };
    plan();
    const stop = onTexts(plan);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [ready, by, qc, pending]);

  // there may be an answer now: the network is back, the server of a crystal is, or the person signed in
  const links = JSON.stringify(crystals.data?.crystals.map((c) => c.remote && linkState(c.remote)));
  // biome-ignore lint/correctness/useExhaustiveDependencies: links — the server of a crystal went or came
  useEffect(() => {
    if (!ready) return;
    const again = () => tryAgain(qc, by, true);
    again();
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [ready, by, qc, links]);

  useEffect(() => {
    if (!ready) return;
    const sweep = () =>
      alone(async () => {
        sweepAside();
        sweepMade(ASIDE_MS);
        await sweepDrafts(ASIDE_MS);
        const saved = await leftovers(qc, by);
        const [one] = saved;
        if (!one) return;
        const go = { word: i18n.t("session.show"), press: () => void navigate({ to: "/records" }) };
        notice(keptWords(saved.map((x) => x.title)), saved.length === 1 ? leadTo(one.ref) : go);
      });
    void sweep();
    const timer = setInterval(() => void sweep(), SWEEP_MS);
    return () => clearInterval(timer);
  }, [ready, by, qc, navigate]);

  useEffect(() => {
    if (!ready || !firstStart()) return;
    // the service may answer after the person has begun to type: that text is no find
    const n = oldTexts().filter((key) => !keyInUse(key)).length;
    const go = { word: i18n.t("session.show"), press: () => void navigate({ to: "/drafts" }) };
    if (n) notice(i18n.t(n === 1 ? "session.one_found" : "session.found", { n }), go, true);
  }, [ready, navigate]);
  return null;
}
