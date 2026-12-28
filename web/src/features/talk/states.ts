// What became of the last question: he says it under the talk. Pure.
import { ApiError } from "../../api/errors";
import { asks } from "../chat/jobState";
import type { Row } from "./rows";

export type State =
  | { is: "done" }
  | { is: "thinks"; since: string }
  | { is: "stopped" | "interrupted" }
  /** It did not leave this computer. */
  | { is: "unsent" }
  | { is: "failed"; reason: string; error?: unknown };

export function stateOf(row: Row): State {
  if (row.kind === "asked") {
    const { state, reason, created_at } = row.asked;
    if (state === "working") return { is: "thinks", since: created_at };
    return state === "failed" ? { is: "failed", reason: reason ?? "" } : { is: state };
  }
  if (row.kind === "sent") {
    const { state, error, at } = row.sent;
    if (state === "sending") return { is: "thinks", since: at };
    if (state === "stopped") return { is: "stopped" };
    // status 0: the service was not reached
    return error instanceof ApiError && error.status
      ? { is: "failed", reason: error.code ?? "", error }
      : { is: "unsent" };
  }
  // work that waits for the person says what it needs on its card
  if (row.kind === "job" && ["queued", "running"].includes(row.job.job.state) && !asks(row.job.job))
    return { is: "thinks", since: row.at };
  return { is: "done" };
}

/** No answer comes without a sign-in. */
export const wantsAccount = (reason: string) =>
  ["auth_required", "agent_not_connected", "agent_signed_out", "agent_key_refused"].includes(reason);

export type Doing = "think" | "search" | "write";
export const doing = (stage?: string | null): Doing =>
  stage === "answering"
    ? "write"
    : ["searching", "statistics", "reading", "organizing"].includes(stage ?? "")
      ? "search"
      : "think";

/** How long it has been: «0:12». The clock of a server may be ahead of ours. */
export function clock(since: string, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return { seconds, text: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` };
}
