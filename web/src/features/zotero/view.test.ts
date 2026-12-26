import { describe, expect, it } from "vitest";
import { keepLine, type View } from "./view";

const base: View = {
  enabled: true,
  picked: [],
  whole: false,
  notes: false,
  read_at: null,
  groups: [],
  job: null,
};

describe("the cached Zotero section", () => {
  it("keeps the line about Zotero when a tick answers without it (zotero-1)", () => {
    const old = { ...base, zotero: { state: "ready", version: "10.0.11" } } as View;
    const fresh = { ...base, whole: true };
    expect(keepLine(old, fresh).zotero).toEqual({ state: "ready", version: "10.0.11" });
    expect(keepLine(old, fresh).whole).toBe(true);
  });
});
