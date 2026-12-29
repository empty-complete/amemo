import type { components } from "../../api/schema";
import type { LinkView } from "./grouping";
import { needOf, otherText } from "./need";

type S = components["schemas"];
type View = S["RecordView"];

const quiet = { offline: null, answers: false, brings: false };
const other = (state: S["VersionState"], more: object = {}) => {
  const crystal = { id: "c", name: "Стройка" };
  const versions = { other: { state, head: "head", kept: false, crystal, who: { name: "Ирина" }, ...more } };
  return { versions } as unknown as Partial<View>;
};
const record = (part: Partial<View> = {}) => ({ ref: "atm:1", payload: {}, ...part }) as View;
const signed = (why: S["AuthorCheck"]["why"]): Partial<View> => ({
  check: { mark: "unconfirmed", why, date: null },
});

test("one word at a time: what became of the record, its signature, the net, a proposal, an answer", () => {
  const all = { ...other("suggested_other", { suggested: "dot" }), ...signed("bad") };
  const now = { offline: { since: "2026-12-26T10:00:00Z" }, answers: true, brings: true };
  expect(needOf(record({ ...all, away_at: "2026-12-20T10:00:00Z" }), now)).toMatchObject({
    is: "away",
    back: true,
  });
  expect(needOf(record(all), now)?.is).toBe("signature");
  expect(needOf(record({ ...all, check: undefined }), now)?.is).toBe("offline");
  expect(needOf(record({ ...all, check: undefined }), { ...now, offline: null })).toMatchObject({
    is: "proposal",
    at: "dot",
  });
  expect(needOf(record(), { ...now, offline: null })?.is).toBe("answer");
  expect(needOf(record(), quiet)).toBeNull();
});

test("a joined record says where it went, and nothing else", () => {
  const into = { ref: "atm:2", label: "Опора 4" };
  const view = record({ merge: { into, merged: [] } as never, away_at: "2026-12-20T10:00:00Z" });
  expect(needOf(view, quiet)).toEqual({ is: "joined", into });
});

test("a replaced record names what took its place; a draft that only would replace it is not named", () => {
  const by = { ref: "atm:2", label: "Анкер заменили бетонным основанием" };
  const link = (other: object, direction = "in") =>
    ({ id: "l", rel: "supersedes", direction, other }) as LinkView;
  const links = [
    link({ ref: "atm:3", label: "Раньше" }, "out"),
    link({ ...by, status: "rejected" }),
    link(by),
  ];
  expect(needOf(record({ status: "superseded" }), { ...quiet, links })).toEqual({ is: "replaced", by });
  expect(needOf(record({ status: "verified" }), { ...quiet, links })).toBeNull();
  expect(needOf(record({ status: "superseded" }), quiet)).toBeNull();
});

test("a signature that waits for the server is not a fault", () => {
  expect(needOf(record(signed("waiting")), quiet)).toBeNull();
  expect(needOf(record(signed("revoked")), quiet)?.is).toBe("signature");
});

test("another text: a newer one, one apart, my own from a page of the crystal; never one left as it is", () => {
  expect(otherText(record(other("newer")))).toEqual({ at: "head" });
  expect(otherText(record(other("apart_same")))).toEqual({ at: "head" });
  expect(otherText(record(other("mine_newer")))).toBeNull();
  expect(otherText(record(other("mine_newer", { mine: true })))).toEqual({ at: "head" });
  expect(otherText(record(other("retired")))).toEqual({ at: "head", crystal: "Стройка" });
  expect(otherText(record(other("newer", { kept: true })))).toBeNull();
  expect(otherText(record(other("same", { mine: true })))).toBeNull();
  expect(otherText(record())).toBeNull();
});

test("another text of a second cloud crystal is said too, unless it is the same or a record of its own", () => {
  const kin = (more: object, versions: object | null | undefined = { other: null }) => {
    const family = [{ same: false, folded: false, apart: false, ...more }];
    return record({ versions: { ...versions, family } as never });
  };
  expect(otherText(kin({}))).toEqual({ step: "elsewhere" });
  expect(otherText(kin({ folded: true }))).toEqual({ step: "elsewhere" });
  expect(otherText(kin({ same: true }))).toBeNull();
  expect(otherText(kin({ apart: true }))).toBeNull();
  // the one that came to the person's own record is opened first
  expect(otherText(kin({}, other("newer").versions))).toEqual({ at: "head" });
  expect(otherText(kin({}, other("newer", { kept: true }).versions))).toEqual({ step: "elsewhere" });
});
