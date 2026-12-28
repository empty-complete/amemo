import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { failed, remark, say } from "../write/submitQueue";
import { type Action, refresh } from "./listActions";
import type { Summary } from "./listRows";

const read = async (ref: string) => data(await api.GET("/records/{ref}", { params: { path: { ref } } }));

const TAG_BYTES = 900_000;
const EMPTY = JSON.stringify({ proposals: [] }).length;
type Packet = { proposals: components["schemas"]["Proposal"][]; bytes: number };

export async function addTags(
  rows: Pick<Summary, "ref" | "crystal">[],
  tags: string[],
  { qc, t, finish, restore }: Action,
) {
  const changes = new Map<string, number>();
  let count = 0;
  let reason: string | undefined;
  const send = async ({ proposals }: Packet) => {
    try {
      const made = data(await api.POST("/submit", { body: { proposals } }));
      count += made.records.length;
      if (made.records.length) changes.set(made.changeset_id, made.records.length);
    } catch (e) {
      reason ??= errorText(e, t("region.offline"));
    }
  };

  // One open packet per crystal. Count UTF-8 bytes including the wrapper and commas.
  const packets = new Map<string, Packet>();
  const encoder = new TextEncoder();
  for (const { ref, crystal } of rows) {
    const view = await read(ref).catch((e) => {
      reason ??= errorText(e, t("region.offline"));
      return null;
    });
    if (!view) continue;
    const before = (view.payload as { tags?: string[] }).tags ?? [];
    const next = [...new Set([...before, ...tags])];
    if (next.length === before.length) continue;
    const proposal: components["schemas"]["Proposal"] = {
      target: "atom",
      record_id: ref.slice(4),
      base_revision: view.revision,
      payload: { ...view.payload, tags: next } as unknown as typeof view.payload,
    };
    const size = encoder.encode(JSON.stringify(proposal)).length;
    if (EMPTY + size > TAG_BYTES) {
      reason ??= t("error.code.too_large");
      continue;
    }
    const key = crystal?.id ?? view.crystal?.id ?? ref;
    let packet = packets.get(key);
    if (packet && (packet.proposals.length === 50 || packet.bytes + 1 + size > TAG_BYTES)) {
      await send(packet);
      packet = undefined;
    }
    if (!packet) {
      packet = { proposals: [], bytes: EMPTY };
      packets.set(key, packet);
    }
    packet.bytes += size + (packet.proposals.length ? 1 : 0);
    packet.proposals.push(proposal);
  }
  for (const packet of packets.values()) await send(packet);
  if (reason) failed(reason);
  const skipped = (n: number) => t("recordList.skipped", { count: n });
  if (!count) {
    remark(skipped(rows.length));
    return;
  }
  finish();
  const result = t("recordList.tagged", { count });
  const toast = count === rows.length ? result : `${result} · ${skipped(rows.length - count)}`;
  say("", toast, t("write.undo"), async () => {
    let left = 0;
    let refusal: string | undefined;
    for (const [id, size] of changes) {
      try {
        const params = { path: { id } };
        const undone = data(await api.POST("/changesets/{id}/revert", { params, body: {} }));
        left += undone.skipped.length;
      } catch (e) {
        refusal ??= errorText(e, t("region.offline"));
        left += size;
      }
    }
    if (refusal) failed(refusal);
    if (left) remark(skipped(left));
    await refresh(qc);
    if (left < count) restore();
  });
  await refresh(qc);
}
