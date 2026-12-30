// What an agent may do in each crystal (GET/PUT /rights): the choice is read, shown as it will be, saved at once.
// The rule itself is on the server (amemo/rights.py); here is only what stands on the page.
import {
  hashKey,
  type Query,
  type QueryClient,
  type QueryKey,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";

export type Rights = components["schemas"]["Rights"];
export type RightsCrystal = Rights["crystals"][number];
export type RightsAgent = components["schemas"]["RightsAgent"];
export type RightsAgents = components["schemas"]["RightsAgents"];
export type CrystalRights = components["schemas"]["CrystalRights"];
export type Mode = components["schemas"]["CatalystPolicyMode"];
export type Sort = RightsCrystal["sort"];
export type Choice = { sort: Sort; mode: Mode } | { crystal: string; mode: Mode };

/** Catalyst in GET /rights?who=; the programs are named by Connection.id. */
export const CATALYST = "catalyst";
/** Every program of this computer without a choice of its own. */
export const OTHERS = "*";
/** A site or a key: by the access it was given (GET /cloud-access/grants). */
export const grantOf = (id: string) => `grant:${id}`;
/** A program of this computer: it keeps to its right by itself, amemo has no lock there. */
export const isProgram = (who: string) => who !== CATALYST && who !== OTHERS && !who.startsWith("grant:");
export const SORTS = ["own", "cloud"] as const;
/** The order of the menu. */
export const MODES = ["service", "read", "deny"] as const;
const WIDTH: Record<Mode, number> = { deny: 0, read: 1, service: 2 };

export const wider = (a: Mode, b: Mode) => WIDTH[a] > WIDTH[b];
/** The right as the server of the crystal lets it be. */
const within = (mode: Mode, server: Mode) => (wider(mode, server) ? server : mode);

/** The crystal does not follow its group: chosen by name, opened by a folder, or narrowed by its server. */
export const apart = (rights: Rights, c: RightsCrystal) => {
  const group = rights[c.sort].mode;
  return c.mode !== group || c.effective !== group;
};

/** The page as the choice makes it: until the server answers, and in a window where nothing is given yet. */
export function chosen(rights: Rights, choice: Choice): Rights {
  const to = (c: RightsCrystal): RightsCrystal => ({
    ...c,
    mode: choice.mode,
    effective: within(choice.mode, c.server),
  });
  if ("crystal" in choice)
    return {
      ...rights,
      // a right equal to the one of the group is no choice of its own: the crystal follows the group again
      crystals: rights.crystals.map((c) =>
        c.id === choice.crystal ? { ...to(c), named: choice.mode !== rights[c.sort].mode } : c,
      ),
    };
  const { sort, mode } = choice;
  // a crystal chosen by name or opened by a folder keeps its own right
  const follows = (c: RightsCrystal) => c.sort === sort && !c.named && !c.folder;
  return {
    ...rights,
    [sort]: { mode },
    crystals: rights.crystals.map((c) => (follows(c) ? to(c) : c)),
  };
}

const read = async (who: string) => data(await api.GET("/rights", { params: { query: { who } } }));
const write = async (who: string, version: number, choice: Choice) =>
  data(await api.PUT("/rights", { body: { version, who, ...choice } }));

const RIGHTS = ["rights"];
const AGENTS = ["rights-agents"];
const OF_CRYSTAL = ["rights-crystal"];
const NOTICE = ["rights-notice"];

/** One version stands over all rights, and a choice over an older one is refused: after a choice the pages on the
 * screen are read again, the others are forgotten. mine — the page that has its answer already. */
function moved(client: QueryClient, mine?: QueryKey) {
  const other = (x: Query) => !mine || x.queryHash !== hashKey(mine);
  for (const queryKey of [RIGHTS, OF_CRYSTAL]) {
    client.removeQueries({ queryKey, type: "inactive", predicate: other });
    void client.invalidateQueries({ queryKey, predicate: other });
  }
  void client.invalidateQueries({ queryKey: AGENTS });
}

/** What was read under the earlier choice is read again: the memory, the suggestions and the talk of Catalyst; the rows
 * that name a site or a key. A choice for an app answers the notice of the update. */
function changed(client: QueryClient, who: string) {
  if (who !== CATALYST) {
    void client.invalidateQueries({ queryKey: NOTICE });
    if (isProgram(who) || who === OTHERS) return;
    for (const queryKey of [["cloud-access", "grants"], ["connections"]])
      void client.invalidateQueries({ queryKey });
    return;
  }
  void client.invalidateQueries({ queryKey: ["catalyst-policy"] });
  for (const key of ["catalyst-personal-memory", "thought-suggestions", "chat-starters", "owner-chat"])
    void client.resetQueries({ queryKey: [key] });
  // the name of a talk can be the theme of an answer that is hidden now; the old one stands until the new one comes
  void client.invalidateQueries({ queryKey: ["chat-threads"] });
}

/** Rights of agents are set by the owner of an amemo of their own; on a team server roles stand in their place. */
export function useSetsRights(): boolean {
  const session = useQuery(q.session()).data;
  return session?.owner === true && !session.role;
}

/** Whose answers these are: another base or another person has rights of its own. */
function useScope() {
  const session = useQuery(q.session());
  const identity = useSyncExternalStore(auth.subscribe, auth.generation, auth.generation);
  return { scope: [session.data?.base, identity], enabled: session.data?.owner === true };
}

export function useRights(who: string) {
  const client = useQueryClient();
  const { scope, enabled } = useScope();
  const key = [...RIGHTS, ...scope, who];
  const query = useQuery({ queryKey: key, queryFn: () => read(who), enabled, staleTime: 0 });
  const accept = async (value: Rights) => {
    // an answer that is still on its way is older than this one
    await client.cancelQueries({ queryKey: key });
    client.setQueryData(key, value);
    moved(client, key);
    changed(client, who);
  };
  const save = useMutation({
    // one after another: each is saved over the version the one before it has left
    scope: { id: `rights-${who}` },
    mutationFn: (choice: Choice) =>
      write(who, client.getQueryData<Rights>(key)?.version ?? query.data?.version ?? 0, choice),
    onSuccess: accept,
    // refused, or changed in another window meanwhile: what is stored is read again
    onError: () => void query.refetch(),
  });
  const choice: Choice | undefined = save.variables;
  const at = choice && ("crystal" in choice ? choice.crystal : choice.sort);
  const quiet = save.error instanceof ApiError && save.error.code === "policy_changed";
  return {
    query,
    rights: query.data && choice && save.isPending ? chosen(query.data, choice) : query.data,
    save,
    /** The choice that was not saved: at — its sort or crystal. */
    failure: at && save.error && !quiet ? { at, error: save.error } : null,
  };
}

/** One line about every agent: how many crystals it sees and in how many it writes. */
export function useRightsAgents(): RightsAgents | undefined {
  const { scope, enabled } = useScope();
  return useQuery({
    queryKey: [...AGENTS, ...scope],
    queryFn: async () => data(await api.GET("/rights/agents")),
    enabled,
    staleTime: 0,
  }).data;
}

/** The other side of the same rights: every agent of one crystal. */
export function useCrystalRights(crystal: string) {
  const client = useQueryClient();
  const { scope, enabled } = useScope();
  const key = [...OF_CRYSTAL, ...scope, crystal];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/rights/crystals/{id}", { params: { path: { id: crystal } } })),
    enabled,
    staleTime: 0,
  });
  const save = useMutation({
    scope: { id: `rights-crystal-${crystal}` },
    mutationFn: ({ who, mode }: { who: string; mode: Mode }) =>
      write(who, client.getQueryData<CrystalRights>(key)?.version ?? query.data?.version ?? 0, {
        crystal,
        mode,
      }),
    onSuccess: async (value, { who, mode }) => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<CrystalRights>(
        key,
        (was) => was && { ...given(was, who, mode), version: value.version },
      );
      moved(client); // this page too: «the other apps» moves the rows of those without a choice of their own
      changed(client, who);
    },
    onError: () => void query.refetch(),
  });
  const { variables: choice, error } = save;
  const quiet = error instanceof ApiError && error.code === "policy_changed";
  return {
    query,
    page: query.data && choice && save.isPending ? given(query.data, choice.who, choice.mode) : query.data,
    save,
    failure: choice && error && !quiet ? { at: choice.who, error } : null,
  };
}

const given = (page: CrystalRights, who: string, mode: Mode): CrystalRights => ({
  ...page,
  agents: page.agents.map((a) =>
    a.who === who ? { ...a, mode, effective: within(mode, page.crystal.server) } : a,
  ),
});

/** Told once after the update: agents now only read cloud crystals. true — the person has not answered yet. */
export function useRightsNotice(): boolean {
  const notice = useQuery({
    queryKey: NOTICE,
    queryFn: async () => data(await api.GET("/rights/notice")),
    enabled: useSetsRights(),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  return notice.data?.due === true;
}

/** undo — programs write in cloud crystals again, as before the update. */
export function useNoticeAnswer() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (answer: "ok" | "undo") => data(await api.POST("/rights/notice", { body: { answer } })),
    onSuccess: (value, answer) => {
      client.setQueryData(NOTICE, value);
      if (answer === "undo") moved(client);
    },
  });
}

/** A page where the rights of programs stand says the same as the notice: seen here, it is not told any more. */
export function useNoticeSeen(here: boolean) {
  const due = useRightsNotice() && here;
  const { mutate } = useNoticeAnswer();
  useEffect(() => {
    if (due) mutate("ok");
  }, [due, mutate]);
}
