// What a shared text does not take goes after it: over the text of now, or from where a typed bibliography began.
import { QueryClient } from "@tanstack/react-query";
import { N1, revisionId, typedService } from "../../test/typedService";
import { overShared } from "./afterShared";
import { fromPayload } from "./proposal";

const bib = { type: "report", title: "Мачта" };
const opened = { kind: "document", label: { ru: "Мачта" }, basis: "author", body: { ru: "до общего" }, bib };
const start = { id: revisionId(1), n: 1, payload: opened };
const card = { bib: { ...bib, publisher: "Наука" }, en: {} };
const typed = { ...fromPayload(opened, undefined, "atom"), revision: 1, card };

test.each<[string, object, number]>([
  ["the bibliography is as it was", bib, 2],
  ["another changed it meanwhile: the two are joined", { ...bib, publisher: "Мир" }, 1],
])("%s", async (_, now, n) => {
  typedService({}, [opened, { ...opened, body: { ru: "общий" }, bib: now }]);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const over = await overShared(qc, N1, typed, { start, formOf: () => undefined });
  expect(over).toMatchObject({
    draft: { body: "общий", card, revision: n },
    base: { id: revisionId(n), n },
  });
});
