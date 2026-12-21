import { expect, it } from "vitest";
import { induced } from "./selection";

it("retains isolated selected nodes when the surrounding view expands", () => {
  expect(induced(["a", "b", "b"], [{ source: "a", target: "c", rel: "ref" }])).toEqual({
    ids: ["a", "b"],
    links: [],
  });
});
