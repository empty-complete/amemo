type T = (key: string, o?: Record<string, unknown>) => string;

/** The state of a Catalyst job in words. A job in waiting_budget that waits for something other than money says
 *  what: the subscription, a retry of its own, or amemo's own runs of the day. «Ожидает бюджета» stays for a real
 *  budget only. */
export function stateText(
  t: T,
  state: string,
  wait?: { waiting?: string | null; switch?: string | null } | null,
) {
  if (state === "waiting_budget" && wait?.waiting) {
    if (wait.waiting === "retry") return t("dialogue.states.waiting_retry");
    return t(`dialogue.states.${waitKind(wait.switch)}`);
  }
  return t(`dialogue.states.${state}`);
}

/** What a wait is for, by its cause: amemo's runs, a sign-in, a client that does not answer, or the subscription's
 *  limit. */
export function waitKind(cause?: string | null) {
  if (cause === "runs_limit") return "waiting_runs";
  if (cause === "provider_refused") return "waiting_signin";
  if (cause === "provider_failed" || cause === "provider_timeout") return "waiting_client";
  return "waiting_subscription";
}

/** When the next try comes, as a person says it: «в 14:30», «завтра в 09:00», «25 декабря в 09:00». */
export function when(t: T, language: string, seconds: number, now = Date.now()) {
  const at = new Date(seconds * 1000);
  const time = at.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" });
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(new Date(now))) / 86_400_000);
  if (days <= 0) return t("dialogue.resource.when_today", { time });
  if (days === 1) return t("dialogue.resource.when_tomorrow", { time });
  return t("dialogue.resource.when_date", {
    time,
    date: at.toLocaleDateString(language, { day: "numeric", month: "long" }),
  });
}
