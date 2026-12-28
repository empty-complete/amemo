// Two new records of one place do not write over each other, and what was left unfinished is found again.
import { ownDraftKey, saveBeside, saveDraft } from "../../features/write/drafts";
import { emptyDraft } from "../../features/write/proposal";
import { draftFor, draftKeyAt } from "./ownDraft";
import { tabs } from "./store";

const text = (label: string) => ({ ...emptyDraft("note"), label });
const place = draftKeyAt({});
/** The page before the press, and the one the press has opened. */
const pressOn = (href: string) => {
  tabs.push(href);
  tabs.push("/ui/new");
};

beforeEach(() => {
  localStorage.clear();
  tabs.start("/ui/");
});

test("a new record has a draft of its own", () => {
  pressOn("/ui/news");
  const one = draftFor({});
  expect(one).toMatch(/^[0-9a-f]{16}$/);
  expect(draftFor({})).not.toBe(one);
});

test("a text left unfinished for the place comes back while no page shows it", () => {
  saveDraft(place, text("Мачта"));
  pressOn("/ui/news");
  expect(draftFor({})).toBeUndefined();
  // another place knows nothing of it
  expect(draftFor({ about: "atm:7" })).toBeDefined();
  pressOn("/ui/new");
  expect(draftFor({})).toBeDefined();
});

test("a text that ended or is typed in another window is not taken for a new record", () => {
  const session = { id: "s", by: "", crystal: null, base: null, began: 1, at: 1, state: "typing" } as const;
  saveBeside(place, { ...text("Лебёдка"), session });
  pressOn("/ui/news");
  const one = draftFor({});
  expect(one).toMatch(/^[0-9a-f]{16}$/);
  expect(draftFor({})).not.toBe(one);
});

test("a draft put aside for the place goes on, unless it stands on the page before", () => {
  const left = saveBeside(place, text("Растяжка"));
  saveBeside(place, emptyDraft("note"));
  pressOn("/ui/news");
  expect(draftFor({})).toBe(left);
  pressOn(`/ui/new?draft=${left}`);
  expect(draftKeyAt({ draft: left })).toBe(ownDraftKey(left));
  expect(draftFor({})).not.toBe(left);
});
