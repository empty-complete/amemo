// «Вошли за 7 дней» (spec «Доступ», «Кто приглашает»): those who joined through this person and further down the chain
// of invited_by, within the last 7 days. Administrators are not taken and the chain does not go past them; those who
// joined earlier stay, but the chain goes on through them. The same rule as team.chain on the server, from the member
// list an administrator already has: the box and the names in the dialog are there before anything is removed.
import type { TeamMember } from "../../api/queries/team";

export const CHAIN_DAYS = 7;
/** Names behind the «i»; then «и ещё N». */
export const CHAIN_NAMES = 5;

export function chainOf(members: TeamMember[], uid: string, now: number = Date.now()): TeamMember[] {
  const since = now - CHAIN_DAYS * 86_400_000;
  const live = members.filter((m) => !m.removed_at && m.role !== "admin" && m.uid !== uid);
  const seen = new Set<string>();
  const out: TeamMember[] = [];
  let edge = [uid];
  while (edge.length) {
    const next: string[] = [];
    for (const m of live)
      if (m.invited_by && edge.includes(m.invited_by) && !seen.has(m.uid)) {
        seen.add(m.uid);
        next.push(m.uid);
        if (Date.parse(m.joined_at) > since) out.push(m);
      }
    edge = next;
  }
  return out.sort((a, b) => Date.parse(a.joined_at) - Date.parse(b.joined_at));
}
