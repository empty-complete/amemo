import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { OntologyProposal } from "./OntologyProposal";

const CRYSTAL = "01a292a2-77b1-7888-8989-000000000001";
const TOKEN = "01a292a2-77b1-7888-8989-000000000002";
const preview = {
  preview: TOKEN,
  generation: 1,
  digest: "a".repeat(64),
  records: 3,
  links: 0,
  move: 0,
  source: {},
  definitions: {},
  diff: { added: ["concept.kind.sample"], removed: [], changed: [] },
  conflicts: [],
};

test("an answer that is not a schema is one short line, with nothing to apply", async () => {
  await renderWithApp(<OntologyProposal answer={{ crystal: CRYSTAL, invalid: true }} />);
  expect(
    await screen.findByText("Схема не получилась. Опишите её подробнее и отправьте ещё раз."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});

test("the proposal is the wizard's preview; only its button applies it", async () => {
  const user = userEvent.setup();
  const applied: unknown[] = [];
  server.use(
    http.post(`*/api/v1/crystals/${CRYSTAL}/ontology/apply`, async ({ request }) => {
      applied.push(await request.json());
      return HttpResponse.json({ generation: 2, digest: "b".repeat(64), lock: {}, materialized: true });
    }),
  );
  await renderWithApp(<OntologyProposal answer={{ crystal: CRYSTAL, preview: preview as never }} />);
  expect(await screen.findByText("Появятся: вид «sample»")).toBeInTheDocument();
  expect(screen.getByText("Старые записи не изменятся")).toBeInTheDocument();
  expect(applied).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Добавить в кристалл" }));
  expect(await screen.findByText("Схема применена.")).toBeInTheDocument();
  expect(applied).toEqual([{ preview: TOKEN }]);
  expect(screen.queryByRole("button", { name: "Добавить в кристалл" })).toBeNull();
});
