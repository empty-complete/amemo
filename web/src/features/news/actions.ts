import type { QueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { refuseSignIn, revokeGrant } from "../cloud/api";
import { withDoor, withWindow } from "../settings/identity/api";
import { settingsWindow } from "../settings/store";
import { pause } from "./guard";
import { type Action, choice, type Need, type S, values, waysOf } from "./kinds";
import { type Answer, isValueQuestion, mark, needs, openItems, type Visit } from "./state";

export const undoAnswer = async (id: string, key?: string, signal?: AbortSignal) =>
  data(
    await api.POST("/needs/answers/{id}/undo", {
      params: { path: { id } },
      ...(key ? { body: { key } } : {}),
      signal,
    }),
  );

export const refresh = (qc: QueryClient) => {
  const keys = ["needs", "record", "history", "records", "crystals", "versions", "documents", "team"];
  for (const key of [...keys, "done", "changes"]) void qc.invalidateQueries({ queryKey: [key] });
};

const seen = (key: string, signal: AbortSignal) =>
  api.POST("/needs/{key}/seen", { params: { path: { key } }, signal });

async function job(row: Need, action: "confirm" | "cancel" | "wait" | "resume", signal: AbortSignal) {
  const v = values(row, "paid");
  return data(
    await api.POST("/catalyst/jobs/{id}/actions", {
      params: { path: { id: v.id } },
      body: {
        action,
        action_key: crypto.randomUUID(),
        ...(action === "cancel" ? {} : { expected_version: v.version, proposal_id: v.proposal }),
      },
      signal,
    }),
  );
}

const currentJob = async (row: Need, signal: AbortSignal) =>
  data(await api.GET("/catalyst/jobs/{id}", { params: { path: { id: values(row, "paid").id } }, signal }));

async function stop(row: Need, signal: AbortSignal) {
  const receipt = await job(row, "cancel", signal);
  return receipt.state === "cancelled" || receipt.stopped ? "stopped" : "finished";
}

async function answer(row: Need, action: Action, signal: AbortSignal): Promise<Answer> {
  const key = row.key;
  const params = { path: { key } };
  const yes = action === "right";
  try {
    switch (row.kind) {
      case "tidy":
        if (yes) await api.PUT("/maintenance", { body: { tidies: true }, signal });
        else await seen(key, signal);
        return { action };
      case "key":
        await api.POST("/needs/{key}/later", { params, signal });
        return { action, undo: "later" };
      case "declined":
      case "answered":
        await seen(key, signal);
        return { action: "right" };
      case "accepted":
        await api.POST("/asks/{aid}/connect", {
          params: { path: { aid: values(row, "accepted").id } },
          signal,
        });
        return { action };
      case "signin":
        await refuseSignIn(values(row, "signin").id);
        return { action: "left" };
      case "mine": {
        const params = { path: { key: values(row, "mine").id } };
        if (!yes)
          await withWindow("revoke", (window) =>
            api.POST("/identity/computers/{key}/revoke", { params, body: { window }, signal }),
          );
        else
          await withWindow("mine", (window) =>
            api.POST("/identity/computers/{key}/mine", { params, body: { window, yes: true }, signal }),
          );
        return { action };
      }
      case "made_on":
        if (yes) {
          const id = values(row, "made_on").id;
          const asks = data(await api.GET("/identity", { signal })).asks ?? [];
          const ask = asks.find((a) => a.id === id);
          if (!id || !ask || asks.some((a) => a.id !== id)) {
            settingsWindow.open("profile");
            throw new Error("compare ids");
          }
          await withDoor(() =>
            api.POST("/identity/id", { body: { id, crystal: ask.crystal, yes: true }, signal }),
          );
          return { action };
        }
        break;
      case "paid": {
        const v = values(row, "paid");
        const way = waysOf(v)[yes ? "right" : "left"] ?? "cancel";
        if (way === "cancel") return { action: await stop(row, signal) };
        if (way === "sign") {
          // for a sign-in the job waits, as after «Войти» in the talk; without a connection it waits already
          if (v.reason !== "connection_required") await job(row, "wait", signal);
          settingsWindow.open("keeper");
          return { action };
        }
        const receipt = await job(row, way, signal);
        if (way !== "wait") return { action, undo: "stop" };
        // The wait has already been accepted. A missing time does not reopen the question.
        if (receipt.state === "waiting_budget") {
          const current = await currentJob(row, signal).catch(() => undefined);
          if (current?.state === "waiting_budget" && current.proposal) {
            const { retry, late } = current.proposal;
            return { action, wait: { retry, late } };
          }
        }
        return { action };
      }
      case "login": {
        const client = values(row, "login").id;
        const list = data(await api.GET("/chat/providers", { signal }));
        const provider = list.providers.find((p) => p.client === client)?.id;
        if (!provider) {
          settingsWindow.open("keeper");
          throw new Error("provider");
        }
        const res = data(
          await api.POST("/chat/providers/{provider}/login", { params: { path: { provider } }, signal }),
        );
        if (!res.opened) settingsWindow.open("keeper");
        return { action: "waiting", undo: "login" };
      }
    }
    const body = { answer: choice(row, action) };
    const result = data(await api.POST("/needs/{key}", { params, body, signal }));
    return { action, undo: result.undo };
  } catch (e) {
    if (e instanceof ApiError && e.code === "already") {
      const by = e.extra.who as S["NeedWho"] | undefined;
      const given = e.extra.answer;
      return { action: typeof given === "string" ? choice(row, given) : null, who: by?.name ?? "" };
    }
    if (e instanceof ApiError && row.kind === "mine") settingsWindow.open("profile");
    if (e instanceof ApiError && e.code === "rebuilt_question") settingsWindow.open("storage");
    throw e;
  }
}

async function back(row: Need, visit: Visit, signal: AbortSignal) {
  const a = visit.answers[row.key];
  if (!a?.undo) return;
  if (a.undo === "later")
    await api.DELETE("/needs/{key}/later", { params: { path: { key: row.key } }, signal });
  else if (a.undo === "stop") {
    const action = await stop(row, signal);
    if (!signal.aborted) visit.answer(row, { action });
    return;
  } else if (a.undo === "grant" && a.grant) await revokeGrant(a.grant);
  else if (a.undo === "parts") {
    for (const item of row.items) {
      if (visit.answers[item.key]?.together === row.key) await back(item, visit, signal);
    }
  } else if (a.undo !== "login") {
    const out = await undoAnswer(a.undo, a.together ? row.key : undefined, signal);
    visit.forget(row, out.skipped);
    if (out.skipped.length) throw new ApiError(409, "", "", "changed_since");
    return;
  }
  visit.forget(row);
}

export async function decide(qc: QueryClient, visit: Visit, row: Need, action: Action, signal: AbortSignal) {
  const choosing = action !== "undo" && isValueQuestion(row);
  if (choosing) {
    const list = qc.getQueryData(needs.queryKey);
    if (visit.checking.has(row.key) || !list?.items.some((r) => !r.late && r.key === row.key))
      throw new ApiError(409, "", "", "changed");
  }
  try {
    if (action === "undo") return await back(row, visit, signal);
    if (visit.answers[row.key]) return;
    if (!row.items.length) {
      const result = await answer(row, action, signal);
      if (!signal.aborted) visit.answer(row, result);
      return;
    }
    const left = openItems(row, visit.answers);
    const fresh = qc.getQueryData(needs.queryKey)?.items.find((r) => mark(r.key) === mark(row.key));
    // The stamped key can only answer exactly what was shown. Never accept a newly arrived group member.
    const whole =
      fresh &&
      fresh.items.length === left.length &&
      left.every((r) => fresh.items.some((i) => i.key === r.key));
    if (fresh && whole) {
      const result = await answer(fresh, action, signal);
      if (signal.aborted) return;
      for (const item of left) visit.answers[item.key] = { ...result, together: row.key };
      visit.answer(row, result);
    } else {
      for (const item of left) {
        const result = await answer(item, action, signal);
        if (signal.aborted) return;
        visit.answer(item, { ...result, together: row.key });
      }
      visit.answer(row, { action, undo: left.some((r) => visit.answers[r.key]?.undo) ? "parts" : null });
    }
  } catch (e) {
    if (choosing && e instanceof ApiError && e.status === 409 && e.code === "changed") {
      visit.checking.set(row.key, qc.getQueryState(needs.queryKey)?.dataUpdateCount ?? 0);
      visit.changed();
    }
    throw e;
  } finally {
    refresh(qc);
    if (action === "undo") {
      void qc
        .refetchQueries({ queryKey: needs.queryKey, type: "active" }, { cancelRefetch: false })
        .then(() => {
          for (const item of row.items.length ? row.items : [row]) visit.holding.delete(item.key);
          visit.changed();
        });
    }
    for (const key of ["maintenance", "identity", "asks", "cloud-access", "chat-providers"])
      void qc.invalidateQueries({ queryKey: [key] });
  }
}

export async function backup(qc: QueryClient) {
  const read = (view: S["Autobackup"]) => qc.setQueryData(["autobackup"], view);
  let view = data(await api.POST("/autobackup/run"));
  read(view);
  while (view.state === "running") {
    await pause(1_000);
    view = data(await api.GET("/autobackup"));
    read(view);
  }
  return view;
}
