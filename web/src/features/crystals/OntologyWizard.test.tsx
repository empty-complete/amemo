import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { chooseValue } from "../../test/select";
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
  // the folder is a rare field: it waits under «Дополнительно»
  await user.click(await screen.findByRole("button", { name: "Дополнительно" }));
  await user.type(screen.getByLabelText(/Перенести записи/), "Lab");
  await user.click(screen.getByRole("button", { name: "Посмотреть изменения" }));
  await screen.findByRole("button", { name: "Подтвердить и применить" });
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  expect(close).toHaveBeenCalledOnce();
  expect(apply).not.toHaveBeenCalled();
});

const state = () => HttpResponse.json({ generation: 1, digest: "a".repeat(64), lock: {}, history: [] });
const answer = (source: Record<string, unknown>) =>
  HttpResponse.json({
    preview: null,
    generation: 1,
    digest: "b".repeat(64),
    source,
    diff: { added: ["concept.kind.trial"], removed: [], changed: [] },
    conflicts: [],
    records: 0,
    links: 0,
    move: 0,
    definitions: {
      concepts: [
        { scheme: "kind", code: "trial", family: "work", label: { ru: "Опыт", en: "Trial" } },
        { scheme: "rel", code: "tests", label: { en: "tests" } },
      ],
      templates: [
        {
          code: "trial",
          applies_to: "trial",
          fields: [{ path: "body", required: true }],
          links: {
            required: [
              { rel: "tests", to_kinds: ["claim"] },
              { rel: "cites", severity: "warning" },
            ],
          },
        },
        { code: "note", applies_to: "note", links: { allowed: [] } },
      ],
    },
  });

test("one archive is uploaded and read by the service; definitions are rows, not JSON", async () => {
  const sent: unknown[] = [];
  server.use(
    http.get("*/api/v1/crystals/:id/ontology", state),
    http.post("*/api/v1/bundles/inspect", () =>
      HttpResponse.json({ upload_id: "u1", report: { format: "ontology" } }),
    ),
    http.post("*/api/v1/crystals/:id/ontology/preview", async ({ request }) => {
      sent.push(await request.json());
      return answer({ kind: "local", path: "ontology.json" });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<OntologyWizard id="one" close={() => {}} />);
  await chooseValue(user, "Источник онтологии", "import");
  const file = new File(["zip"], "ontology.zip", { type: "application/zip" });
  // the app's file button: our words on the button, the browser's input behind it
  expect(screen.getByRole("button", { name: /Архив \.zip/ })).toBeInTheDocument();
  await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file);
  expect(await screen.findByText("ontology.zip")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Локальный файл схемы/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Посмотреть изменения" }));
  // a change is named by the definitions, not by its code
  expect(await screen.findByText("Добавлены · Вид: Опыт")).toBeInTheDocument();
  await user.click(await screen.findByText(/Виды, поля и правила связей · 4/));
  expect(screen.getByText(/· Опыт · Из работы/)).toBeVisible();
  expect(screen.getByText(/нужно: tests → claim · желательно: cites · нужно поле: body/)).toBeVisible();
  expect(screen.getByText(/· без связей/)).toBeVisible();
  expect(document.querySelector("pre")).toBeNull();
  expect(sent).toEqual([{ upload: "u1", renames: {} }]);
});

test("a Git branch is sent as a ref and the preview names the pinned commit", async () => {
  let sent: unknown;
  server.use(
    http.get("*/api/v1/crystals/:id/ontology", state),
    http.post("*/api/v1/crystals/:id/ontology/preview", async ({ request }) => {
      sent = await request.json();
      return answer({ kind: "git", commit: "c".repeat(40) });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<OntologyWizard id="one" close={() => {}} />);
  await chooseValue(user, "Источник онтологии", "git");
  await user.type(
    screen.getByRole("textbox", { name: "Репозиторий GitHub" }),
    "https://github.com/owner/schema",
  );
  await user.clear(screen.getByLabelText("Ветка, тег или коммит"));
  await user.type(screen.getByLabelText("Ветка, тег или коммит"), "v1.2");
  await user.click(screen.getByRole("button", { name: "Посмотреть изменения" }));
  // the commit, under «Дополнительно» of the preview, is shortened to 8 characters; the copy icon takes the whole value
  await screen.findByText(/Проверено записей/);
  const more = screen.getAllByRole("button", { name: "Дополнительно" });
  await user.click(more[more.length - 1] as HTMLElement);
  expect(await screen.findByText("c".repeat(8))).toBeVisible();
  expect(screen.queryByText("c".repeat(40))).toBeNull();
  expect(sent).toEqual({
    git: { url: "https://github.com/owner/schema", ref: "v1.2", path: "ontology.json" },
    renames: {},
  });
});
