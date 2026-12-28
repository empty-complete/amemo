import type { QueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { failed, remark, say } from "../write/submitQueue";

type Away = components["schemas"]["RecordsAway"];
export type Action = {
  qc: QueryClient;
  t: TFunction;
  restore: () => void;
  finish: () => void;
};

export async function refresh(qc: QueryClient) {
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
