// Only the author filter tells two sign-ins to the same site apart by their short ids.
import { useQuery } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { siteName } from "../../ui/format";
import { type CloudGrant, cloudGrants } from "./api";

export function useSiteGrants(wanted: boolean) {
  const local = useQuery(q.session()).data?.local;
  const grants = useQuery({ ...cloudGrants, enabled: wanted && !!local, retry: false });
  return local && wanted ? grants.data : undefined;
}

export function siteNames(writers: Iterable<string>, grants: CloudGrant[] | undefined) {
  // Include other active sign-ins so the short id stays on a selected chip when the menu closes.
  const ids = new Set(writers);
  for (const grant of grants ?? []) if (grant.kind === "sign_in") ids.add(grant.agent);
  const first = new Map<string, string>();
  const names = new Map<string, string>();
  for (const id of ids) {
    if (!id.startsWith("model:cloud-")) continue;
    const site = siteName(id.slice("model:".length));
    if (!site) continue;
    const other = first.get(site);
    if (!other) first.set(site, id);
    else {
      names.set(other, `${site} · ${other.slice(-4)}`);
      names.set(id, `${site} · ${id.slice(-4)}`);
    }
  }
  return names;
}
