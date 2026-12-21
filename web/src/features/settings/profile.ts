// The person's name (amemo.identity, spec 2026-12-13-amemo-person-identity-design): one name, kept by the service
// (person.name), signs the person's records and the records a model made for them. Settings «Имя» changes it
// through PATCH /identity; the sidebar and the greeting read it from the session. A name typed before this was kept
// only in this browser: it is sent to the service once, while the service still has the default name.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";

const legacyKey = (base: string, agent: string) => `amemo.profile.name:${JSON.stringify([base, agent])}`;

function legacyName(key: string): string | null {
  try {
    return localStorage.getItem(key)?.trim() || null;
  } catch {
    return null;
  }
}

function dropLegacy(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // without storage there is nothing to drop
  }
}

/** Queries that show who made a record: read again after the name changes. */
const AUTHORSHIP = ["session", "record", "records", "changes", "history", "search", "news", "review-item"];

export const identityApi = {
  rename: async (name: string) => data(await api.PATCH("/identity", { body: { name } })),
};

export function useProfileName() {
  const { data: session } = useQuery(q.session());
  const qc = useQueryClient();
  const handle = session?.agent.startsWith("person:") ? session.agent.slice("person:".length) : "";
  const person = session?.person?.name?.trim() ?? "";
  // a team server keeps its members' names: the name is changed only in the person's own app
  const editable = !!session && session.agent.startsWith("person:") && !session.role && session.can_write;
  const rename = useMutation({
    mutationFn: identityApi.rename,
    onSuccess: (me) => {
      // the session holds the name at once; everything that shows authorship is read again
      qc.setQueryData(q.session().queryKey, (old) =>
        old ? { ...old, person: { uid: me.uid, name: me.name } } : old,
      );
      for (const key of AUTHORSHIP) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
  // carry over a name typed before the service kept it, once: only over the default name
  const key = session?.base ? legacyKey(session.base, session.agent) : null;
  const carried = useRef(false);
  useEffect(() => {
    if (!key || !editable || carried.current) return;
    const old = legacyName(key);
    if (!old) return;
    if (person && person !== handle) {
      dropLegacy(key);
      return;
    }
    carried.current = true;
    if (old !== person) rename.mutate(old, { onSuccess: () => dropLegacy(key) });
    else dropLegacy(key);
  }, [key, editable, person, handle, rename]);
  // the default name is the login: a generic one (owner, user…) is not a name to greet with
  const plausible =
    /^[\p{L}][\p{L} .’'-]{0,63}$/u.test(handle) && !/^(owner|user|local|reader|writer)$/i.test(handle);
  const name = (person && person !== handle) || plausible ? person || handle : "";
  return {
    name,
    /** What the field shows: the service's name, the login one included. */
    value: person || handle,
    editable,
    ready: !!session,
    setName: (next: string) => rename.mutateAsync(next.trim()),
    saving: rename.isPending,
    error: rename.error,
  };
}
