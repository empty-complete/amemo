// What an agent may do in each crystal (GET/PUT /rights): the choice is read, shown as it will be, saved at once.
// The rule itself is on the server (amemo/rights.py); here is only what stands on the page.
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";

export type Rights = components["schemas"]["Rights"];
export type RightsCrystal = Rights["crystals"][number];
export type Mode = components["schemas"]["CatalystPolicyMode"];
export type Sort = RightsCrystal["sort"];
export type Choice = { sort: Sort; mode: Mode } | { crystal: string; mode: Mode };

/** Catalyst in GET /rights?who=; the programs are named by Connection.id. */
export const CATALYST = "catalyst";
export const SORTS = ["own", "cloud"] as const;
/** The order of the menu. */
export const MODES = ["service", "read", "deny"] as const;
const WIDTH: Record<Mode, number> = { deny: 0, read: 1, service: 2 };

export const wider = (a: Mode, b: Mode) => WIDTH[a] > WIDTH[b];

/** The crystal does not follow its group: chosen by name, opened by a folder, or narrowed by its server. */
export const apart = (rights: Rights, c: RightsCrystal) => {
  const group = rights[c.sort].mode;
  return c.mode !== group || c.effective !== group;
};

/** The page as the choice makes it, until the server answers. */
export function chosen(rights: Rights, choice: Choice): Rights {
  const to = (c: RightsCrystal): RightsCrystal => ({
    ...c,
    mode: choice.mode,
    effective: wider(choice.mode, c.server) ? c.server : choice.mode,
  });
  if ("crystal" in choice)
    return { ...rights, crystals: rights.crystals.map((c) => (c.id === choice.crystal ? to(c) : c)) };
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

/** What was read under the earlier choice is read again: the memory, the suggestions and the talk of Catalyst; a choice
 * for a program answers the notice of the update. */
function changed(client: QueryClient, who: string) {
  if (who !== CATALYST) {
    void client.invalidateQueries({ queryKey: NOTICE });
    return;
  }
  void client.invalidateQueries({ queryKey: ["catalyst-policy"] });
  for (const key of ["catalyst-personal-memory", "thought-suggestions", "chat-starters", "owner-chat"])
    void client.resetQueries({ queryKey: [key] });
}

export function useRights(who: string) {
  const client = useQueryClient();
  const session = useQuery(q.session());
  const identity = useSyncExternalStore(auth.subscribe, auth.generation, auth.generation);
  const key = ["rights", session.data?.base, identity, who];
  const query = useQuery({
    queryKey: key,
    queryFn: () => read(who),
    enabled: session.data?.owner === true,
    staleTime: 0,
  });
  const accept = async (value: Rights) => {
    // an answer that is still on its way is older than this one
    await client.cancelQueries({ queryKey: key });
    client.setQueryData(key, value);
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
    /** Back to an earlier choice, whatever was saved since. */
    restore: async (choice: Choice) => {
      const now = await client.fetchQuery({ queryKey: key, queryFn: () => read(who), staleTime: 0 });
      await accept(await write(who, now.version, choice));
    },
  };
}

const NOTICE = ["rights-notice"];

/** Told once after the update: agents now only read cloud crystals. true — the person has not answered yet. */
export function useRightsNotice(): boolean {
  const session = useQuery(q.session());
  const notice = useQuery({
    queryKey: NOTICE,
    queryFn: async () => data(await api.GET("/rights/notice")),
    enabled: session.data?.owner === true && !session.data.role,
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
    onSuccess: (value) => {
      client.setQueryData(NOTICE, value);
      void client.invalidateQueries({ queryKey: ["rights"] });
    },
  });
}
