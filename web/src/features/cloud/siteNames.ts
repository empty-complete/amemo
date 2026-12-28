// The day belongs in the author filter alone, and only when two sign-ins would have the same name.
import { useQuery } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { dayText, siteName } from "../../ui/format";
import { type CloudGrant, cloudGrants } from "./api";

export function useSiteGrants(wanted: boolean) {
  const local = useQuery(q.session()).data?.local;
  const grants = useQuery({ ...cloudGrants, enabled: wanted && !!local, retry: false });
  return local && wanted ? grants.data : undefined;
}

export function siteNames(writers: Iterable<string>, grants: CloudGrant[] | undefined, lang: string) {
  const dates = new Map<string, string>();
  for (const g of grants ?? []) if (g.kind === "sign_in") dates.set(g.agent, g.created_at);
  const sites = new Map<string, string[]>();
  // Include other active sign-ins so the day stays on a selected chip when the menu closes.
  for (const id of new Set([...writers, ...dates.keys()])) {
    if (!id.startsWith("model:cloud-")) continue;
    const site = siteName(id.slice("model:".length));
    if (site) sites.set(site, [...(sites.get(site) ?? []), id]);
  }
  const names = new Map<string, string>();
  for (const [site, ids] of sites) {
    if (ids.length < 2) continue;
    const days = ids.sort().map((id) => {
      const at = dates.get(id);
      return at ? `${site} · ${dayText(at, lang)}` : site;
    });
    // The same day twice, or no longer on this computer.
    ids.forEach((id, i) => {
      const name = days[i] ?? site;
      names.set(id, days.indexOf(name) === days.lastIndexOf(name) ? name : `${name} (${i + 1})`);
    });
  }
  return names;
}
