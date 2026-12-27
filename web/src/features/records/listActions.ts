import type { QueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { failed, notice, say } from "../write/submitQueue";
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
    "crystals",
    "review-items",
  ];
  await Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

// A later batch can fail. The first ones still have their count and their Undo.
async function change(refs: string[], back: boolean, t: TFunction) {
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
  return result;
}

export async function putAway(refs: string[], back: boolean, { qc, t, finish, restore }: Action) {
  const { done, skipped } = await change(refs, back, t);
  const count = done.length;
  const left = (count: number) => t("recordList.skipped", { count });
  if (!count) {
    if (skipped.length) notice(left(skipped.length));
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
    const undone = await change(done, !back, t);
    if (undone.skipped.length) notice(left(undone.skipped.length));
    await refresh(qc);
    if (undone.done.length) restore();
  });
  await refresh(qc);
}

const read = async (ref: string) => data(await api.GET("/records/{ref}", { params: { path: { ref } } }));

export async function addTags(rows: Summary[], tags: string[], { qc, t, finish, restore }: Action) {
  // A cloud crystal can only be written on its own. Isolate records of unknown origin too.
  const packets = new Map<string, components["schemas"]["Proposal"][]>();
  for (const { ref, crystal } of rows) {
    const view = await read(ref).catch(() => null);
    if (!view) continue;
    const before: string[] = view.payload.tags ?? [];
    const next = [...new Set([...before, ...tags])];
    if (next.length === before.length) continue;
    const key = crystal?.id ?? view.crystal?.id ?? ref;
    const proposals = packets.get(key) ?? [];
    proposals.push({
      target: "atom",
      record_id: ref.slice(4),
      base_revision: view.revision,
      payload: { ...view.payload, tags: next } as unknown as typeof view.payload,
    });
    packets.set(key, proposals);
  }
  const changes = new Map<string, number>();
  let count = 0;
  for (const proposals of packets.values()) {
    try {
      const made = data(await api.POST("/submit", { body: { proposals } }));
      count += made.records.length;
      if (made.records.length) changes.set(made.changeset_id, made.records.length);
    } catch {
      // The refused rows are counted with the other skips below.
    }
  }
  const skipped = (n: number) => t("recordList.skipped", { count: n });
  if (!count) {
    notice(skipped(rows.length));
    return;
  }
  finish();
  const result = t("recordList.tagged", { count });
  const toast = count === rows.length ? result : `${result} · ${skipped(rows.length - count)}`;
  say("", toast, t("write.undo"), async () => {
    let left = 0;
    for (const [id, size] of changes) {
      try {
        const params = { path: { id } };
        const undone = data(await api.POST("/changesets/{id}/revert", { params, body: {} }));
        left += undone.skipped.length;
      } catch {
        left += size;
      }
    }
    if (left) notice(skipped(left));
    await refresh(qc);
    if (left < count) restore();
  });
  await refresh(qc);
}
