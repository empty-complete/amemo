import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { OntologyWizard } from "./OntologyWizard";

test("cancelling a folder preview never activates the branch or moves its records", async () => {
  const close = vi.fn();
  const apply = vi.fn();
  server.use(
    http.get("*/api/v1/crystals/:id/ontology", () =>
      HttpResponse.json({ generation: 1, digest: "a".repeat(64), lock: {}, history: [] }),
    ),
    http.post("*/api/v1/crystals/:id/ontology/preview", async ({ request }) => {
      expect(await request.json()).toMatchObject({ builtin: "research", folder: "Lab" });
      return HttpResponse.json({
        preview: "01a292a2-77b1-7888-8989-000000000001",
        generation: 1,
        digest: "b".repeat(64),
        source: {},
        diff: { added: [], removed: [], changed: [] },
        conflicts: [],
        records: 2,
        links: 0,
        move: 2,
        definitions: {},
      });
    }),
    http.post("*/api/v1/crystals/:id/ontology/apply", () => {
      apply();
      return HttpResponse.json({});
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<OntologyWizard id="one" close={close} />);
  await user.type(screen.getByLabelText(/Перенести записи/), "Lab");
  await user.click(screen.getByRole("button", { name: "Посмотреть изменения" }));
  await screen.findByRole("button", { name: "Подтвердить и применить" });
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  expect(close).toHaveBeenCalledOnce();
  expect(apply).not.toHaveBeenCalled();
});
