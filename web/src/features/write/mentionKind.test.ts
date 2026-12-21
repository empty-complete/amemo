// @ in the record editor offers the atoms of the mention kind (a person by default) from the records of that kind,
// not the eight mixed suggestions filtered down to it.
import { QueryClient } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { fetchMentions, mentionMatches, setMentionKind } from "./mentionKind";

afterEach(() => localStorage.clear());

test("the editor's @ asks for the mention kind only, so people are not crowded out", async () => {
  const notes = Array.from({ length: 8 }, (_, i) => ({
    ref: `atm:0193b7c2-0000-7000-8000-0000000001${String(i).padStart(2, "0")}`,
    label: `Заметка ${i}`,
    target: "atom",
    kind_or_class: "note",
  }));
  const kinds: string[][] = [];
  const seen = ({ request }: { request: Request }) => {
    const url = new URL(request.url);
    if (url.pathname === "/api/v1/records") kinds.push(url.searchParams.getAll("kind"));
  };
  server.use(http.get("/api/v1/suggest", () => HttpResponse.json(notes)));
  server.events.on("request:start", seen);
  const first = db.records[0];
  if (!first) throw new Error("no sample records");
  db.records.push({
    ...first,
    ref: "atm:0193b7c2-0000-7000-8000-000000000202",
    label: "Анна Петрова",
    kind_or_class: "person",
    about: [],
    tags: [],
  });
  setMentionKind("person");
  const got = await fetchMentions(new QueryClient(), "");
  server.events.removeListener("request:start", seen);
  expect(got.map((h) => h.label)).toEqual(["Анна Петрова"]);
  expect(kinds).toEqual([["person"]]);
});

test("names that start with what is typed come first, eight at most", () => {
  const list = ["Иван Анин", "Анна", "Банан", ...Array.from({ length: 10 }, (_, i) => `Ан ${i}`)].map(
    (label, i) => ({
      ref: `atm:${i}`,
      label,
    }),
  );
  const got = mentionMatches(list, "ан");
  expect(got).toHaveLength(8);
  expect(got[0]?.label.toLowerCase().startsWith("ан")).toBe(true);
  expect(mentionMatches(list, "банан").map((h) => h.label)).toEqual(["Банан"]);
});
