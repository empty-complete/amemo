// The person's name (amemo.identity, spec 2026-12-13-amemo-person-identity-design).
// - The person of their own local service (session.local) or a member of a team server (session.role): the name
//   kept by the service (person.name) signs their records; Settings «Имя» changes it through PATCH /identity (only
//   on the local service: a team server keeps its members' names).
// - Anyone else (a token on a shared service): Session.person is the service owner, not the reader, so it is never
//   shown as theirs; the name stays in this browser, as before, and greets them.
// A name typed before the service kept it lived only in this browser. It is never sent by itself: the field shows it
// as an unsaved value, and it becomes the signature only when the person saves it; until then it still greets them.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";

const changed = "amemo:profile-name";
const temporary = new Map<string, string>();
const legacyKey = (base: string, agent: string) => `amemo.profile.name:${JSON.stringify([base, agent])}`;

function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", listener);
  };
}

function readLocal(key: string): string {
  if (temporary.has(key)) return temporary.get(key) ?? "";
  try {
    return localStorage.getItem(key)?.trim() ?? "";
  } catch {
    return "";
  }
}

function writeLocal(key: string, name: string | null) {
  try {
    if (name) localStorage.setItem(key, name);
    else localStorage.removeItem(key);
    temporary.delete(key);
  } catch {
    if (name) temporary.set(key, name);
    else temporary.delete(key);
  }
  window.dispatchEvent(new Event(changed));
}

/** Queries that show who made a record, and the own Pass Card, which says «Имя изменилось»: read again after the
 * name changes. */
const AUTHORSHIP = [
  "session",
  "record",
  "records",
  "changes",
  "history",
  "search",
  "news",
  "review-item",
  "people",
];

export const identityApi = {
  /** everywhere — the line «Имя изменится везде.» was on the screen: the name goes to the servers too. */
  rename: async ({ name, everywhere }: { name: string; everywhere?: boolean }) =>
    data(await api.PATCH("/identity", { body: { name, everywhere: !!everywhere } })),
  /** A member in the browser of a team server: their name on this server (PUT /team/me). */
  renameHere: async ({ name }: { name: string; everywhere?: boolean }) => {
    const me = data(await api.PUT("/team/me", { body: { name } }));
    return { uid: me.uid, name: me.name };
  },
};

export function useProfileName() {
  const { data: session } = useQuery(q.session());
  const qc = useQueryClient();
  const handle = session?.agent.startsWith("person:") ? session.agent.slice("person:".length) : "";
  // Session.person is the reader's own only on their local service or on a team server
  const theirs = !!session && session.agent.startsWith("person:") && (!!session.local || !!session.role);
  const person = theirs ? (session?.person?.name?.trim() ?? "") : "";
  // the local service keeps the name (PATCH /identity); a member of a team server changes it there (PUT /team/me)
  const server = theirs && !session?.local && !!session?.role;
  const editable = theirs && ((!!session?.local && !!session.can_write) || server);
  const key = session?.base ? legacyKey(session.base, session.agent) : null;
  const local = useSyncExternalStore(subscribe, () => (key ? readLocal(key) : ""));
  const rename = useMutation({
    mutationFn: server ? identityApi.renameHere : identityApi.rename,
    onSuccess: (me) => {
      // the session holds the name at once; everything that shows authorship is read again
      qc.setQueryData(q.session().queryKey, (old) =>
        old ? { ...old, person: { uid: me.uid, name: me.name } } : old,
      );
      for (const k of AUTHORSHIP) void qc.invalidateQueries({ queryKey: [k] });
      // the name of this browser has become the signature (or was replaced by another): it is not needed any more
      if (key) writeLocal(key, null);
    },
  });
  // the default name is the login: a generic one (owner, user…) is not a name to greet with
  const plausible =
    /^[\p{L}][\p{L} .’'-]{0,63}$/u.test(handle) && !/^(owner|user|local|reader|writer)$/i.test(handle);
  const service = person && (person !== handle || plausible) ? person : "";
  /** A name of this browser not yet saved as the signature (only where the service keeps the name). */
  const pending = editable && local && local !== person ? local : "";
  const name = local || service || (plausible ? handle : "");
  return {
    name,
    /** What the field shows: the unsaved name of this browser, else the signature (or the browser's name). */
    value: theirs ? pending || person || handle : local || handle,
    pending,
    /** What is saved now: the signature, or the name of this browser. */
    saved: theirs ? person || handle : local || handle,
    /** The field saves to the service; otherwise it keeps the name in this browser, as before. */
    editable,
    browser: !theirs,
    ready: !!session,
    /** On a team server the name changes there only; elsewhere everywhere decides whether it goes to servers. */
    server,
    setName: async (next: string, everywhere = false) => {
      const text = next.trim();
      if (editable) return void (await rename.mutateAsync({ name: text, everywhere }));
      if (key) writeLocal(key, text || null);
    },
    /** The service did not take the name now: it waits in this browser, and the field of the Profile shows it. */
    keep: (next: string) => {
      if (key && next.trim()) writeLocal(key, next.trim());
    },
    saving: rename.isPending,
  };
}
