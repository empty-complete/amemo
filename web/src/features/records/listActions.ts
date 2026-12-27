import type { QueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { failed, notice, say } from "../write/submitQueue";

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

export async function addTags(refs: string[], tags: string[], { qc, t, finish, restore }: Action) {
  const proposals: components["schemas"]["Proposal"][] = [];
  for (const ref of refs) {
    const view = await read(ref);
    const before: string[] = view.payload.tags ?? [];
    const next = [...new Set([...before, ...tags])];
    if (next.length === before.length) continue;
    proposals.push({
      target: "atom",
      record_id: ref.slice(4),
      base_revision: view.revision,
      payload: { ...view.payload, tags: next } as unknown as typeof view.payload,
    });
  }
  if (!proposals.length) {
    notice(t("recordList.skipped", { count: refs.length }));
    return;
  }
  const made = data(await api.POST("/submit", { body: { proposals } }));
  finish();
  say("", t("recordList.tagged", { count: proposals.length }), t("write.undo"), async () => {
    try {
      const params = { path: { id: made.changeset_id } };
      const undone = data(await api.POST("/changesets/{id}/revert", { params, body: {} }));
      if (undone.skipped.length) notice(t("recordList.skipped", { count: undone.skipped.length }));
      await refresh(qc);
      restore();
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    }
  });
  await refresh(qc);
}
