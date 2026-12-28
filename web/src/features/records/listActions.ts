import type { QueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { failed, remark, say } from "../write/submitQueue";
import type { Summary } from "./listRows";

type Away = components["schemas"]["RecordsAway"];
type Action = {
  qc: QueryClient;
  t: TFunction;
  restore: () => void;
  finish: () => void;
};

async function refresh(qc: QueryClient) {
  const keys = [
    "record",
    "records",
    "records-about",
    "folders",
    "changes",
    "tags",
    "search",
    "find",
    "pick",
    "crystals",
    "review-items",
  ];
  await Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

// A later batch can fail. The first ones still have their count and their Undo.
async function change(refs: string[], back: boolean, { qc, t }: Pick<Action, "qc" | "t">) {
  const session = qc.getQueryData(q.session().queryKey);
  const result: Away = { done: [], skipped: [] };
  for (let i = 0; i < refs.length; i += 2000) {
    try {
      const body = { refs: refs.slice(i, i + 2000) };
      const part = data(await api.POST(back ? "/records/back" : "/records/away", { body }));
      result.done.push(...part.done);
      result.skipped.push(...part.skipped);
    } catch (e) {
      failed(errorText(e, t("region.offline")));
      break;
    }
  }
  if (result.done.length) {
    for (const key of ["search", "find", "pick"]) qc.removeQueries({ queryKey: [key], type: "inactive" });
    if (!back && session) {
      const storage = await import("../find/recent").catch(() => undefined);
      storage?.recent.dropRecords(JSON.stringify([session.base, session.agent]), result.done);
    }
  }
  return result;
}

export async function putAway(refs: string[], back: boolean, { qc, t, finish, restore }: Action) {
  const { done, skipped } = await change(refs, back, { qc, t });
  const count = done.length;
  const left = (count: number) => t("recordList.skipped", { count });
  if (!count) {
    if (skipped.length) remark(left(skipped.length));
    return;
  }
  finish();
  const records = t("records.count", { count });
  const result =
    back && count === 1
      ? t("recordList.brought")
      : t(back ? "recordList.backCount" : "recordList.putCount", { records });
  const toast = skipped.length ? `${result} · ${left(skipped.length)}` : result;
  say("", toast, t("write.undo"), async () => {
    const undone = await change(done, !back, { qc, t });
    if (undone.skipped.length) remark(left(undone.skipped.length));
    await refresh(qc);
    if (undone.done.length) restore();
  });
  await refresh(qc);
}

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
