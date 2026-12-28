import { ApiError } from "../../api/errors";
import type { ProviderUsage } from "../statusbar/limits";
import { cardOf, overOf, withoutTitle } from "./cards";
import { shortOf, wholeOf } from "./names";
import type { Offer, Row, Turn } from "./rows";
import type { Sent } from "./sent";
import { clock, stateOf } from "./states";
import { limitOf } from "./wait";

const at = "2026-12-28T09:00:00Z";
const now = Date.parse(at);
const later = (hours: number) => new Date(now + hours * 3_600_000).toISOString();

const sent = (state: Sent["state"], error?: unknown): Row => ({
  kind: "sent",
  id: "q",
  at,
  sent: { id: "q", owner: "o", thread: null, room: 1, text: "?", at, files: [], fresh: true, state, error },
});

test("a question the service was not reached with has not left, one it refused has failed", () => {
  expect(stateOf(sent("sending"))).toEqual({ is: "thinks", since: at });
  expect(stateOf(sent("failed", new TypeError("fetch"))).is).toBe("unsent");
  expect(stateOf(sent("failed", new ApiError(0, "offline"))).is).toBe("unsent");
  const refused = new ApiError(502, "failed", undefined, "usage_limit");
  expect(stateOf(sent("failed", refused))).toEqual({ is: "failed", reason: "usage_limit", error: refused });
});

test("the time he thinks is told from the first second, also where the clock of the service is ahead", () => {
  expect(clock(at, now + 900).text).toBe("0:00");
  expect(clock(at, now + 72_000).text).toBe("1:12");
  expect(clock(at, now - 5_000).text).toBe("0:00");
});

test("a question waits for the last of the used-up limits; the limit of one model has another way out", () => {
  type Window = ProviderUsage["windows"][number];
  const share = (kind: Window["kind"], percent: number, hours: number): Window => ({
    kind,
    percent,
    resets_at: later(hours),
    minutes: null,
    scope: null,
  });
  const of = (...windows: Window[]) => {
    const row = { provider: "claude", name: "Claude", client: "claude-code", state: "ok", windows };
    return limitOf([row] as ProviderUsage[], "claude-code", now);
  };
  expect(of(share("session", 100, 2), share("week", 100, 30))).toEqual({ until: later(30), model: false });
  expect(of(share("model", 100, 5), share("week", 40, 30))).toEqual({ until: later(5), model: true });
  // over by now, or far from its end: nobody knows what to wait for
  expect(of(share("session", 100, -1), share("week", 10, 30))).toBeNull();
});

const offer = (more: Partial<Offer>): Offer => ({
  id: "c",
  how: "folded",
  title: "Трос",
  text: "Смазать до мая.",
  links: [],
  crystal: null,
  folder: null,
  record: null,
  state: "offered",
  ...more,
});
const turn = (one: Offer | null): Turn => ({
  id: "t",
  thread: "t",
  task: "ask",
  question: "?",
  answer: "",
  created_at: at,
  sources: [],
  followups: [],
  offer: one,
});

test("changes of the person stand on an open card only; an answer that was written down has no card", () => {
  expect(cardOf(turn(offer({})), { title: "Канат" })?.title).toBe("Канат");
  expect(cardOf(turn(offer({ state: "written" })), { title: "Канат" })?.title).toBe("Трос");
  expect(cardOf(turn(offer({ how: "answer", state: "written" })))).toBeNull();
  const over = [null, offer({ how: "answer" }), offer({ how: "check" })].map((one) => overOf(turn(one)));
  expect(over).toEqual([false, false, true]);
});

test("a heading that says the title is not said again in the text", () => {
  expect(withoutTitle("## Трос\n\nСмазать.", "трос")).toBe("Смазать.");
  expect(withoutTitle("Трос\nСмазать.", "Трос")).toBe("Трос\nСмазать.");
  expect(withoutTitle("## Канат\nСмазать.", "Трос")).toBe("## Канат\nСмазать.");
});

test("a folder is told with the one above it where its crystal has two of this name", () => {
  const main = { name: "Основной" };
  expect(shortOf(main, null, [])).toBe("Основной");
  expect(shortOf(main, "Мачта/Идеи", ["Идеи/Старые", "Мачта/Идеи"])).toBe("Идеи");
  expect(shortOf(main, "Мачта/Идеи", ["Идеи", "Мачта/Идеи"])).toBe("Мачта › Идеи");
  expect(wholeOf(main, "Мачта/Идеи")).toBe("Основной · Мачта › Идеи");
});
