import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import KindFile from "./KindFile";
import { OntologyWizard } from "./OntologyWizard";

const more = async (user: UserEvent) =>
  user.click(await screen.findByRole("button", { name: "Дополнительно" }));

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
  await more(user);
  await user.type(screen.getByLabelText(/Перенести записи/), "Lab");
  await user.click(screen.getByRole("button", { name: "Посмотреть изменения" }));
  // moved records are not «Старые записи не изменятся»
  expect(await screen.findByText("Изменятся 2 записи")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Применить" })).toBeEnabled();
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

test("three answers; what will come is said by name, and only the button adds it", async () => {
  const sent: unknown[] = [];
  const close = vi.fn();
  let added = ["concept.kind.trial", "concept.rel.tests", "template.atom.trial"];
  server.use(
    http.get("*/api/v1/crystals/:id/ontology", state),
    http.post("*/api/v1/crystals/:id/ontology/preview", async ({ request }) => {
      sent.push(await request.json());
      const body = (await answer({}).json()) as Record<string, unknown>;
      const diff = { added, removed: [], changed: [] };
      return HttpResponse.json({ ...body, preview: "01a292a2-77b1-7888-8989-000000000001", diff });
    }),
    http.post("*/api/v1/crystals/:id/ontology/apply", state),
  );
  const user = userEvent.setup();
  const { unmount } = await renderWithApp(<OntologyWizard id="one" close={close} />);
  const answers = within(screen.getByRole("radiogroup", { name: "Что вы ведёте?" })).getAllByRole("radio");
  expect(answers.map((x) => x.closest("label")?.textContent)).toEqual([
    "Исследования",
    "Проекты",
    "Свой набор",
  ]);
  await user.click(screen.getByRole("radio", { name: "Свой набор" }));
  await user.click(screen.getByRole("button", { name: "Посмотреть изменения" }));
  // the rule of a new kind comes with it and is not named again
  expect(await screen.findByText("Появятся: вид «Опыт», связь «tests»")).toBeInTheDocument();
  expect(screen.getByText("Старые записи не изменятся")).toBeInTheDocument();
  expect(sent).toEqual([{ library: true, renames: {} }]);
  await user.click(screen.getByRole("button", { name: "Добавить в кристалл" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  unmount();
  // the crystal has all of it already: nothing to press but «Закрыть»
  added = [];
  await renderWithApp(<OntologyWizard id="one" close={close} />);
  await user.click(screen.getByRole("button", { name: "Посмотреть изменения" }));
  expect(await screen.findByText("Ничего не изменится")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Добавить|Применить/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(close).toHaveBeenCalledTimes(2);
});

test("records in the way are named, and nothing can be applied", async () => {
  server.use(
    http.get("*/api/v1/crystals/:id/ontology", state),
    http.post("*/api/v1/crystals/:id/ontology/preview", async () => {
      const body = (await answer({}).json()) as Record<string, unknown>;
      return HttpResponse.json({ ...body, conflicts: ["kind.trial"] });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<OntologyWizard id="one" close={() => {}} />);
  await user.click(screen.getByRole("button", { name: "Посмотреть изменения" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Не подходит: вид «Опыт»");
  expect(screen.queryByText("Старые записи не изменятся")).toBeNull();
  expect(screen.queryByRole("button", { name: /Добавить|Применить/ })).toBeNull();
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
  await more(user);
  expect(screen.queryByRole("radio", { name: /GitHub/ })).toBeNull();
  await user.click(screen.getByRole("radio", { name: "Из файла" }));
  // the button is not dead without a file: it says what it needs
  await user.click(screen.getByRole("button", { name: "Посмотреть изменения" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Выберите архив");
  const file = new File(["zip"], "ontology.zip", { type: "application/zip" });
  // the app's file button: our words on the button, the browser's input behind it
  expect(screen.getByRole("button", { name: /Архив \.zip/ })).toBeInTheDocument();
  await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file);
  expect(await screen.findByText("ontology.zip")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Файл с видами/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Посмотреть изменения" }));
  // a change is named by the definitions, not by its code
  expect(await screen.findByText("Появятся: вид «Опыт»")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Подробно" }));
  expect(screen.getByText(/· Опыт$/)).toBeVisible();
  expect(screen.getByText(/нужно: tests → claim · желательно: cites · нужно поле: body/)).toBeVisible();
  expect(screen.getByText(/· без связей/)).toBeVisible();
  expect(document.querySelector("pre")).toBeNull();
  expect(sent).toEqual([{ upload: "u1", renames: {} }]);
});

test("a previous version needs its preview and an explicit press to replace the current kinds", async () => {
  const user = userEvent.setup();
  const applied: unknown[] = [];
  const preview = "01a292a2-77b1-7888-8989-000000000001";
  const previous = { generation: 1, digest: "a".repeat(64), version: "1" };
  const now = { generation: 2, digest: "b".repeat(64), version: "2" };
  const state = { ...now, lock: {}, history: [now, previous] };
  server.use(
    http.get("*/api/v1/crystals/:id/ontology", () => HttpResponse.json(state)),
    http.post("*/api/v1/crystals/:id/ontology/preview", async ({ request }) => {
      expect(await request.json()).toEqual({ rollback: previous.digest });
      return HttpResponse.json({
        preview,
        generation: 2,
        digest: previous.digest,
        source: {},
        diff: { added: [], removed: ["concept.kind.trial"], changed: [] },
        conflicts: [],
        records: 0,
        links: 0,
        move: 0,
        definitions: {},
      });
    }),
    http.post("*/api/v1/crystals/:id/ontology/apply", async ({ request }) => {
      applied.push(await request.json());
      return HttpResponse.json({ ...previous, lock: {} });
    }),
  );
  await renderWithApp(<KindFile id="one" />);
  await screen.findByText("Версия 2");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  const ready = await screen.findByRole("dialog", { name: "Готовые виды" });
  expect(within(ready).getByRole("radio", { name: "Исследования" })).toBeVisible();
  expect(within(ready).queryByText("Дополнительно")).toBeNull();
  const leave = holdLeaving();
  await user.keyboard("{Escape}");
  expect(ready.closest(".modal-overlay")).toHaveAttribute("inert");
  await leave.done();
  expect(ready).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  const dialog = await screen.findByRole("dialog", { name: "Заменить виды?" });
  expect(applied).toEqual([]);
  await user.click(within(dialog).getByRole("button", { name: "Заменить" }));
  await screen.findByText("Виды заменены");
  await waitFor(() => expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert"));
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
  expect(applied).toEqual([{ preview }]);
});

test("Undo after a file and ready-made kinds previews the version from the file", async () => {
  const user = userEvent.setup();
  const previews: unknown[] = [];
  let generation = 1;
  const current = () => HttpResponse.json({ generation, digest: String(generation).repeat(64), lock: {} });
  server.use(
    http.post("*/api/v1/bundles/inspect", () =>
      HttpResponse.json({ upload_id: "uploaded", report: { format: "ontology" } }),
    ),
    http.get("*/api/v1/crystals/:id/ontology", current),
    http.post("*/api/v1/crystals/:id/ontology/preview", async ({ request }) => {
      previews.push(await request.json());
      const body = (await answer({}).json()) as Record<string, unknown>;
      return HttpResponse.json({
        ...body,
        preview: `01a292a2-77b1-7888-8989-00000000000${generation}`,
        generation,
        digest: String(generation + 1).repeat(64),
      });
    }),
    http.post("*/api/v1/crystals/:id/ontology/apply", () => {
      generation++;
      return current();
    }),
  );
  await renderWithApp(<KindFile id="one" />);
  const pick = await screen.findByLabelText("Выбрать", { selector: "input" });
  await user.upload(pick, new File(["zip"], "kinds.zip", { type: "application/zip" }));
  await user.click(await screen.findByRole("button", { name: "Заменить" }));
  await screen.findByText("Версия 2");
  const add = screen.getByRole("button", { name: "Добавить" });
  await waitFor(() => expect(add).toBeEnabled());
  await user.click(add);
  await user.click(await screen.findByRole("button", { name: "Посмотреть изменения" }));
  await user.click(await screen.findByRole("button", { name: "Добавить в кристалл" }));
  await screen.findByText("Версия 3");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Виды заменены")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  await screen.findByRole("dialog", { name: "Заменить виды?" });
  expect(previews).toEqual([
    { upload: "uploaded" },
    { builtin: "research", renames: {} },
    { rollback: "2".repeat(64) },
  ]);
  expect(generation).toBe(3);
});
