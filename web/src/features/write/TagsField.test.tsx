import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { emptyDraft } from "./proposal";
import { RecordEditor } from "./RecordEditor";
import { flushAll, resetQueue } from "./submitQueue";

async function tagsField() {
  const [a, b, c] = db.records;
  if (!a || !b || !c) throw new Error("нет образцов");
  a.tags = ["работа-дом"];
  b.tags = ["работа-дом"];
  c.tags = ["Работа"];
  const user = userEvent.setup();
  await renderWithApp(
    <RecordEditor
      initial={emptyDraft("note")}
      draftKey="tags-field-test"
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  return { user, field: await screen.findByRole("combobox", { name: "Теги" }) };
}

test("the editor tag field: «работа» typed in full and Enter adds #Работа, not #работа-дом", async () => {
  const { user, field } = await tagsField();
  await user.type(field, "работа");
  await screen.findByRole("option", { name: /^#работа-дом/ });
  await user.keyboard("{Enter}");
  // the chosen tags are pills with a remove button each
  expect(screen.getByRole("button", { name: "Убрать Работа" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Убрать работа-дом" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Убрать работа" })).toBeNull();
});

test("a new tag typed in the field and saved with Ctrl+Enter at once is in the payload", async () => {
  const sent: { proposals: { payload: { tags?: string[] } }[] }[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.clone().json()) as (typeof sent)[number]);
      return HttpResponse.json({
        changeset_id: "fixture",
        complete: true,
        records: [{ ref: "atm:fixture" }],
        queued: [],
        report: {},
      });
    }),
  );
  const onQueued = vi.fn();
  const user = userEvent.setup();
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft("note"), label: "Заметка" }}
      draftKey="tags-field-ctrl-enter"
      onQueued={onQueued}
      onCancel={vi.fn()}
    />,
  );
  await user.type(await screen.findByRole("combobox", { name: "Теги" }), "квартал");
  await user.keyboard("{Control>}{Enter}{/Control}");
  await waitFor(() => expect(onQueued).toHaveBeenCalled());
  flushAll();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["квартал"]);
  resetQueue();
});

test("text typed while save waits for the tag pool is saved too, not the draft save started with", async () => {
  const sent: { proposals: { payload: { label?: unknown; tags?: string[] } }[] }[] = [];
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  server.use(
    http.get("/api/v1/tags", async () => {
      await gate;
      return HttpResponse.json([]);
    }),
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.clone().json()) as (typeof sent)[number]);
      return HttpResponse.json({
        changeset_id: "fixture",
        complete: true,
        records: [{ ref: "atm:fixture" }],
        queued: [],
        report: {},
      });
    }),
  );
  const onQueued = vi.fn();
  const user = userEvent.setup();
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft("note"), label: "Заметка" }}
      draftKey="tags-field-late-pool"
      onQueued={onQueued}
      onCancel={vi.fn()}
    />,
  );
  await user.type(await screen.findByRole("combobox", { name: "Теги" }), "квартал");
  await user.keyboard("{Control>}{Enter}{/Control}");
  await user.type(screen.getByRole("textbox", { name: "Заголовок" }), " плюс");
  open();
  await waitFor(() => expect(onQueued).toHaveBeenCalled());
  flushAll();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.proposals[0]?.payload.label).toEqual({ ru: "Заметка плюс" });
  expect(sent[0]?.proposals[0]?.payload.tags).toEqual(["квартал"]);
  resetQueue();
});

test("save asks the pool for all tags at once and Save waits disabled meanwhile", async () => {
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const asked = new Set<string>();
  server.use(
    http.get("/api/v1/tags", async ({ request }) => {
      const url = new URL(request.url);
      if (url.searchParams.get("limit") === "200") asked.add(url.searchParams.get("q") ?? "");
      await gate;
      return HttpResponse.json([]);
    }),
  );
  const onQueued = vi.fn();
  const user = userEvent.setup();
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft("note"), label: "Заметка", values: { tags: ["альфа", "бета", "гамма"] } }}
      draftKey="tags-parallel"
      onQueued={onQueued}
      onCancel={vi.fn()}
    />,
  );
  const button = await screen.findByRole("button", { name: "Записать" });
  await user.click(button);
  await waitFor(() => expect(asked).toEqual(new Set(["альфа", "бета", "гамма"])));
  expect(button).toBeDisabled();
  open();
  await waitFor(() => expect(onQueued).toHaveBeenCalled());
  resetQueue();
});
