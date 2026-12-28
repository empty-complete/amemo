// What Catalyst has to say (GET /catalyst/notices) and the answers to it: one thing at a time, first the message about
// the new defaults, then an offer; an offer with «Да» is kept until «Как раньше». «Вернуть» opens the question again.
import type { components } from "../api/schema";

type Notice = components["schemas"]["CatalystNotice"];
export type NoticeAnswer = "seen" | "yes" | "no" | "later" | "undo" | "back";

const sample = (): { notice: Notice; answer?: "yes" | "no" | "later" }[] => [
  {
    notice: {
      id: "0193b7c2-5e1a-7d40-9f2e-0000000000c1",
      kind: "defaults",
      seen: false,
      data: {},
      from: {
        when: "now",
        week_share: null,
        catalyst_verifies: false,
        auto_merge: false,
        verify_budget: 100,
      },
      to: { when: "day", week_share: 10, catalyst_verifies: true, auto_merge: true, verify_budget: 200 },
      answered_at: null,
    },
  },
  {
    notice: {
      id: "0193b7c2-5e1a-7d40-9f2e-0000000000c2",
      kind: "links",
      seen: false,
      data: { percent: 40, kept: 2, of: 60 },
      from: { links_weekly: false },
      to: { links_weekly: true },
      answered_at: null,
    },
  },
];

export function catalystNotices() {
  const rows = sample();
  return {
    list: (): components["schemas"]["CatalystNotices"] => ({
      open: rows.find((r) => !r.answer)?.notice ?? null,
      agreed: rows.filter((r) => r.answer === "yes" && r.notice.kind !== "defaults").map((r) => r.notice),
    }),
    /** false — there is no such notice. */
    answer(id: string, word: NoticeAnswer): boolean {
      const row = rows.find((r) => r.notice.id === id);
      if (!row) return false;
      if (word === "back") {
        delete row.answer;
        row.notice.answered_at = null;
        return true;
      }
      const back = row.answer === "yes" || (!row.answer && row.notice.kind === "defaults");
      const taken = word === "undo" ? "no" : word;
      if (taken === "seen") row.notice.seen = true;
      else if (word === "undo" ? back : word === "yes" || !row.answer) {
        row.answer = taken;
        row.notice.seen = true;
        row.notice.answered_at = new Date().toISOString();
      }
      return true;
    },
  };
}
