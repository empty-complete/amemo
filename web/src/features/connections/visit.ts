// What only this visit of «Приложения» knows about its places. A place that did not come to a connection does not stay
// as a mark: what the service remembers of a failed press, of a step or of a foreign entry is shown only after a press
// made here, and is [Подключить] again when the page is left, unless the person has taken the command of the step.
import { useSyncExternalStore } from "react";

type Work = "connect" | "check" | "off";
interface Visit {
  /** Places a request runs for now, and which. */
  work: ReadonlyMap<string, Work>;
  /** Places pressed here: they say what came of it. */
  pressed: ReadonlySet<string>;
  /** Of them those whose command was copied or whose link was opened: they wait on when the page is left. */
  taken: ReadonlySet<string>;
  /** Distributions of WSL that were looked into in vain, and why. */
  shut: ReadonlyMap<string, string>;
  /** Sites the person went to: until when amemo waits for their sign-in; 0 — it waits no more. */
  waits: ReadonlyMap<string, number>;
  /** Sign-ins that were let in: the code for their page, and when. */
  codes: ReadonlyMap<string, { code: string; at: number }>;
  /** What became of them: the app has come (true), or nobody typed the code. */
  ends: ReadonlyMap<string, boolean>;
  /** Places taken away: they go for good when the line with the way back has gone. */
  gone: ReadonlySet<string>;
}
const NOTHING: Visit = {
  work: new Map(),
  pressed: new Set(),
  taken: new Set(),
  shut: new Map(),
  waits: new Map(),
  codes: new Map(),
  ends: new Map(),
  gone: new Set(),
};

let state = NOTHING;
const subs = new Set<() => void>();
const set = (part: Partial<Visit>) => {
  state = { ...state, ...part };
  for (const f of subs) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

const withAll = <T>(old: ReadonlySet<T>, more: Iterable<T>) => new Set([...old, ...more]);
const without = <T>(old: ReadonlySet<T>, id: T) => new Set([...old].filter((x) => x !== id));
const but = <T>(old: ReadonlyMap<string, T>, id: string) => new Map([...old].filter(([x]) => x !== id));

export const visit = {
  now: () => state,
  /** Until the returned call these places are in work. */
  work(ids: string[], what: Work = "connect") {
    set({ work: new Map([...state.work, ...ids.map((id) => [id, what] as const)]) });
    return () => set({ work: new Map([...state.work].filter(([id]) => !ids.includes(id))) });
  },
  press: (ids: string[]) => set({ pressed: withAll(state.pressed, ids) }),
  take: (id: string) => set({ pressed: withAll(state.pressed, [id]), taken: withAll(state.taken, [id]) }),
  /** The row is [Подключить] again. */
  forget: (id: string) => set({ pressed: without(state.pressed, id), taken: without(state.taken, id) }),
  /** The page is left: what has failed, a site that did not come among it, is not said again. */
  leave: () =>
    set({
      pressed: state.taken,
      shut: NOTHING.shut,
      waits: new Map([...state.waits].filter(([, until]) => until > Date.now())),
    }),
  /** What came of looking into a distribution; null — it was looked into. */
  shut: (id: string, why: string | null) =>
    set({ shut: why ? new Map([...state.shut, [id, why]]) : but(state.shut, id) }),
  wait: (site: string, until: number) => set({ waits: new Map([...state.waits, [site, until]]) }),
  /** amemo lets nobody in any more: the site did not come. */
  lapse: (site: string) => state.waits.get(site) && set({ waits: new Map([...state.waits, [site, 0]]) }),
  /** The site has come, or was given up. */
  stopWaiting: (site: string) => state.waits.has(site) && set({ waits: but(state.waits, site) }),
  code: (request: string, code: string) =>
    set({ codes: new Map([...state.codes, [request, { code, at: Date.now() }]]) }),
  noCode: (request: string) => state.codes.has(request) && set({ codes: but(state.codes, request) }),
  end: (request: string, came: boolean) => set({ ends: new Map([...state.ends, [request, came]]) }),
  hide: (id: string) => set({ gone: withAll(state.gone, [id]) }),
  unhide: (id: string) => set({ gone: without(state.gone, id) }),
  reset: () => set(NOTHING),
};

export const useVisit = () => useSyncExternalStore(subscribe, visit.now, visit.now);
