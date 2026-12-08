import { atomRef, recordPath } from "./ref";

test("ent: is the same address as atm:", () => {
  expect(atomRef("ent:0193b7c2-5e1a-7d40-9f2e-000000000003")).toBe(
    "atm:0193b7c2-5e1a-7d40-9f2e-000000000003",
  );
  expect(atomRef("ent:sp20_13330")).toBe("atm:sp20_13330");
  expect(atomRef("atm:x")).toBe("atm:x");
});

test("every record opens on the atom page", () => {
  expect(recordPath("ent:abc")).toEqual({ to: "/atom/$ref", params: { ref: "atm:abc" } });
  expect(recordPath("atm:abc")).toEqual({ to: "/atom/$ref", params: { ref: "atm:abc" } });
});
