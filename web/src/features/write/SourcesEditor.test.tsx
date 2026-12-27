// Literature 5.9 and 6.10: two cards hold one file without ranges, and the draft asks which work the quote is of.
import { waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import type { DraftSource } from "./proposal";
import { SourcesEditor } from "./SourcesEditor";

vi.mock("../source/DocumentActions", () => ({ DocumentActions: () => null }));

const OBJ = "obj:0193b7c2-5e1a-7d40-9f2e-0000000000b1";
const FIRST = { id: "atm:first", label: "Первый доклад", part: null, short: "Иванов, 2020" };
const SECOND = { id: "atm:second", label: "Второй доклад", part: null, short: "Петров, 2020" };

function serve(cards: unknown[]) {
  const asked: string[] = [];
  server.use(
    http.get("/api/v1/objects/:id", ({ params }) => {
      asked.push(String(params.id));
      return HttpResponse.json({ id: OBJ, kind: "file", original_name: "proc.pdf", versions: [], cards });
    }),
  );
  return asked;
}

const quote: DraftSource = {
  object: OBJ,
  object_name: "proc.pdf",
  object_version: 1,
  selectors: [{ type: "page", value: "4" }],
  quote: "Ветровая нагрузка",
};

let last: DraftSource[] = [];
function Editor({ source }: { source: DraftSource }) {
  const [sources, setSources] = useState([source]);
  last = sources;
  return <SourcesEditor sources={sources} issues={{}} onChange={setSources} />;
}

test("two cards of the whole file: the draft offers both, and the answer may be changed", async () => {
  serve([FIRST, SECOND]);
  const user = userEvent.setup();
  await renderWithApp(<Editor source={quote} />);
  await waitFor(() => expect(selectTrigger("Документ")).toHaveTextContent("Какой документ?"));
  await choose(user, "Документ", "Второй доклад");
  expect(last[0]).toMatchObject({ edition: "atm:second", edition_label: "Петров, 2020", quote: quote.quote });
  await choose(user, "Документ", "Первый доклад");
  expect(last[0]?.edition).toBe("atm:first");
  await choose(user, "Документ", "Какой документ?");
  expect(last).toEqual([quote]);
});

test("one card for the page asks nothing, and a saved source keeps the card it names", async () => {
  const asked = serve([FIRST, SECOND, { id: "atm:part", label: "Глава", part: "3-5", short: "Глава" }]);
  const { unmount } = await renderWithApp(<Editor source={quote} />);
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(() => selectTrigger("Документ")).toThrow();
  unmount();
  await renderWithApp(<Editor source={{ ...quote, edition: "atm:second" }} />);
  expect(() => selectTrigger("Документ")).toThrow();
  expect(asked).toHaveLength(1);
});
