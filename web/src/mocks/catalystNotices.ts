// What Catalyst has to say (GET /catalyst/notices) and the answers to it: one thing at a time, an offer with «Да» is
// kept until «Как раньше», «Вернуть» opens the question again. He is silent unless a test or a scene names what he
// says: the message about the new defaults comes once in a life.
import type { components } from "../api/schema";

type Notice = components["schemas"]["CatalystNotice"];
export type NoticeAnswer = "seen" | "yes" | "no" | "later" | "undo" | "back";

/** One of each, with the numbers of its sentence (amemo/catalyst/offers.py). */
const SAMPLES: Record<Notice["kind"], Pick<Notice, "data" | "from" | "to">> = {
  defaults: {
    data: {},
    from: { when: "now", week_share: null, catalyst_verifies: false, auto_merge: false, verify_budget: 100 },
    to: { when: "day", week_share: 10, catalyst_verifies: true, auto_merge: true, verify_budget: 200 },
  },
  links: {
    data: { percent: 40, kept: 2, of: 60 },
    from: { links_weekly: false },
    to: { links_weekly: true },
  },
  clean: { data: { clean: 58, of: 60 }, from: { verify_budget: 200 }, to: { verify_budget: 30 } },
  cards: { data: {}, from: { cards_model: null }, to: { cards_model: "claude-code:claude-sonnet-5" } },
  limit: { data: {}, from: { when: "now" }, to: { when: "day" } },
  plenty: { data: {}, from: { links_weekly: true }, to: { links_weekly: false } },
};

export function sampleNotice(kind: Notice["kind"], n = 1): Notice {
  return {
    id: `0193b7c2-5e1a-7d40-9f2e-0000000000c${n}`,
    kind,
    seen: false,
    ...structuredClone(SAMPLES[kind]),
    answered_at: null,
  };
}

/** says — what he has to say, the first one first. */
export function catalystNotices(says: Notice["kind"][] = []) {
  const rows: { notice: Notice; answer?: "yes" | "no" | "later" }[] = says.map((kind, i) => ({
    notice: sampleNotice(kind, i + 1),
  }));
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
