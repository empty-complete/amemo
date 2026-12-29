// One answer for the bar, the talk and the two pages of the settings. A connected own model has no provider.
import { keeperOf, useConnections } from "../chat/api";
import { type Provider, providerOf, usable, useAgent, useProviders } from "./api";
import { useSpending } from "./spending";

export type Power = {
  state: "reading" | "none" | "off" | "on";
  /** The switch itself, even when the program is missing and state is «none». */
  switchedOff: boolean;
  pending: boolean;
  turnOn: () => Promise<void>;
};

/** Without a chosen agent, prefer a program that can already answer. */
function firstOf(providers: Provider[] | undefined) {
  const usual = providers?.find((p) => p.id === "claude");
  return usual && usable(usual) ? usual : (providers?.find(usable) ?? usual ?? providers?.[0]);
}

/** list — the page itself needs the accounts. Else look only when there is no agent. */
export function useKeeper(list: boolean, picked?: string) {
  const connections = useConnections();
  const { query, owner } = connections;
  const keeper = keeperOf(query.data);
  const missing = !!query.data && !keeper;
  const readAccounts = list || missing;
  const listed = useProviders(owner && readAccounts);
  const providers = listed.data?.providers;
  const his = keeper && providerOf(providers, keeper.client);
  const provider = providers?.find((p) => p.id === picked) ?? (keeper ? his : firstOf(providers));
  // Older services give the switch only in the settings. The connected talk reads the cache alone.
  const legacy = !!query.data && query.data.catalyst_enabled === undefined;
  const { query: spending, save: spend } = useSpending(legacy && readAccounts);
  const enabled = query.data?.catalyst_enabled ?? spending.data?.enabled;
  const save = useAgent("linker");
  const state = (): Power["state"] => {
    if (!query.data || (missing && (listed.isPending || (legacy && spending.isPending)))) return "reading";
    // A disabled query can still hold accounts from before the latest agent check.
    if (readAccounts) {
      if (provider ? !usable(provider) : !keeper) return "none";
    } else if (!keeper?.available) return "none";
    return !keeper || enabled === false ? "off" : "on";
  };
  const power: Power = {
    state: state(),
    switchedOff: enabled === false,
    pending: save.isPending || spend.isPending,
    turnOn: async () => {
      if (!keeper && provider && usable(provider)) await save.mutateAsync({ provider });
      if (enabled === false) await spend.mutateAsync({ enabled: true });
    },
  };
  return { connections, keeper, listed, his, provider, save, power };
}
