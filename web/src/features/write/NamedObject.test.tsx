import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { problem } from "../../mocks/handlers-b";
import { writeLog } from "../../mocks/handlers-d";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { emptyDraft } from "./proposal";
import { RecordEditor } from "./RecordEditor";

const body = "Черновой текст о проекте.";

async function enterSubject(kind = "note") {
  const user = userEvent.setup();
  const onQueued = vi.fn();
  await renderWithApp(
    <RecordEditor
      initial={{ ...emptyDraft(kind), body }}
      draftKey="named-object-test"
      onQueued={onQueued}
      onCancel={vi.fn()}
    />,
  );
  const title = await screen.findByRole("textbox", { name: "Заголовок" });
  await user.click(title);
  await user.paste("Моя незаконченная заметка");
  const picker = screen.getByRole("combobox", { name: "О чём" });
  await user.click(picker);
  await user.paste("InchTools");
  return { user, title, picker, onQueued };
}

/** Kind of the new object: the shared KindPicker, opened in place and limited to object kinds. */
async function chooseKind(
  user: ReturnType<typeof userEvent.setup>,
  dialog: ReturnType<typeof within>,
  name: RegExp,
) {
  const group = within(dialog.getByRole("group", { name: "Класс объекта" }));
  await user.click(group.getByRole("button", { name: /Вид:/ }));
  await user.click(await group.findByRole("button", { name }));
}

async function openPicker(kind = "note") {
  const editor = await enterSubject(kind);
  const { user } = editor;
  await user.click(await screen.findByRole("option", { name: /Создать объект/ }));
  const dialog = within(await screen.findByRole("dialog", { name: "Создать объект" }));
  expect(dialog.getByRole("textbox", { name: "Название" })).toHaveValue("InchTools");
  return { ...editor, dialog };
}

test("Escape closes subject suggestions and keeps their query without cancelling the note", async () => {
  const { user, picker } = await enterSubject();
  await screen.findByRole("option", { name: /Создать объект/ });
  const editorKeys = vi.fn();
  window.addEventListener("keydown", editorKeys);
  try {
    await user.keyboard("{Escape}");
    expect(editorKeys).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", editorKeys);
  }
  await waitFor(() => expect(picker).toHaveAttribute("aria-expanded", "false"));
  expect(picker).toHaveFocus();
  expect(picker).toHaveValue("InchTools");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await user.keyboard("{ArrowDown}");
  expect(await screen.findByRole("option", { name: /Создать объект/ })).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(picker).toHaveAttribute("aria-expanded", "false"));
  await user.tab();
  expect(screen.getByRole("combobox", { name: "Теги" })).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Убрать InchTools" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(writeLog).toHaveLength(0);
});

test("kind and explicit confirmation are required; double click attaches one atom of that kind", async () => {
  const { user, dialog, title, picker, onQueued } = await openPicker();
  const create = dialog.getByRole("button", { name: "Создать и добавить" });
  expect(create).toBeDisabled();
  expect(writeLog).toHaveLength(0);
  await user.click(dialog.getByRole("textbox", { name: "Название" }));
  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(onQueued).not.toHaveBeenCalled();
  await chooseKind(user, dialog, /^изделие/i);
  await user.dblClick(create);
  expect(await screen.findByRole("button", { name: "Убрать InchTools" })).toBeVisible();
  await waitFor(() => expect(picker).toHaveFocus());
  expect(db.records.filter((row) => row.label === "InchTools")).toMatchObject([
    { target: "atom", kind_or_class: "artifact" },
  ]);
  expect(title).toHaveValue("Моя незаконченная заметка");
  expect(screen.getByRole("textbox", { name: "Текст записи" })).toHaveTextContent(body);
  expect(onQueued).not.toHaveBeenCalled();
});

test("service rejection leaves the name and note editable; Esc returns without attaching an object", async () => {
  const { user, dialog, title, picker, onQueued } = await openPicker();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.post("/api/v1/submit", async () => {
      await pending;
      return problem(403, "Доступ запрещён");
    }),
  );
  await chooseKind(user, dialog, /^изделие/i);
  const create = dialog.getByRole("button", { name: "Создать и добавить" });
  await user.click(create);
  try {
    await waitFor(() => expect(dialog.getByRole("button", { name: "Отмена" })).toBeDisabled());
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(create).toHaveFocus();
  } finally {
    release();
  }
  expect(await dialog.findByRole("alert")).toBeVisible();
  expect(dialog.getByRole("textbox", { name: "Название" })).toHaveValue("InchTools");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(picker).toHaveFocus());
  expect(title).toHaveValue("Моя незаконченная заметка");
  expect(screen.getByRole("textbox", { name: "Текст записи" })).toHaveTextContent(body);
  expect(screen.queryByRole("button", { name: "Убрать InchTools" })).toBeNull();
  expect(onQueued).not.toHaveBeenCalled();
});

test("Cancel returns focus to the subject picker and keeps the open note", async () => {
  const { user, dialog, picker, title } = await openPicker();
  await user.click(dialog.getByRole("button", { name: "Отмена" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(picker).toHaveFocus());
  expect(picker).toHaveAttribute("aria-expanded", "false");
  expect(title).toHaveValue("Моя незаконченная заметка");
  expect(writeLog).toHaveLength(0);
  await user.keyboard("{ArrowDown}");
  expect(await screen.findByRole("option", { name: /Создать объект/ })).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(picker).toHaveAttribute("aria-expanded", "false"));
  expect(picker).toHaveFocus();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await user.keyboard("{Escape}");
  expect(await screen.findByRole("alertdialog")).toBeVisible();
});

test("the field limits the kind choices to those its template accepts", async () => {
  const { user, dialog } = await openPicker("sensor_reading");
  const group = within(dialog.getByRole("group", { name: "Класс объекта" }));
  await user.click(group.getByRole("button", { name: /Вид:/ }));
  await waitFor(() => {
    const kinds = group
      .getAllByRole("button")
      .filter((b) => b.hasAttribute("aria-pressed"))
      .map((b) => b.textContent);
    expect(kinds).toHaveLength(1);
    expect(kinds[0]).toMatch(/изделие/i);
  });
});

test("«Создать» posts an atom of the chosen object kind", async () => {
  const { user, dialog } = await openPicker();
  let sent: unknown;
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({
        changeset_id: "0193b7c2-5e1a-7d40-9f2e-0000000000ab",
        complete: true,
        records: [{ ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000aa" }],
        queued: [],
        report: {},
      });
    }),
  );
  await chooseKind(user, dialog, /^изделие/i);
  await user.click(dialog.getByRole("button", { name: "Создать и добавить" }));
  await waitFor(() => expect(sent).toBeTruthy());
  expect((sent as { proposals: unknown[] }).proposals).toEqual([
    { target: "atom", payload: { kind: "artifact", label: { en: "InchTools" } } },
  ]);
});

test.each([
  { agent: "model:fixture", can_write: true },
  { agent: "person:reader", can_write: false },
])("checks current session before submitting as $agent", async (permissions) => {
  const { user, dialog } = await openPicker();
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, ...permissions })));
  await chooseKind(user, dialog, /^изделие/i);
  await user.click(dialog.getByRole("button", { name: "Создать и добавить" }));
  expect(await dialog.findByRole("alert")).toBeVisible();
  expect(writeLog).toHaveLength(0);
});
