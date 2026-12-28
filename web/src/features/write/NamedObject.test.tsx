import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { problem } from "../../mocks/handlers-b";
import { writeLog } from "../../mocks/handlers-d";
import { server } from "../../mocks/node";
import { onPage } from "../../test/onPage";
import { renderWithApp } from "../../test/render";
import { loadDraft } from "./drafts";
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
      session={onPage().session}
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
  const group = within(dialog.getByRole("group", { name: "Вид объекта" }));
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

/** The page of a new record: its crystal is known a moment after it opens. */
function Opening() {
  const [crystal, setCrystal] = useState<string>();
  return (
    <>
      <button type="button" onClick={() => setCrystal("01a2b523-8cb7-73cb-b224-7656183dc93b")}>
        кристалл известен
      </button>
      <RecordEditor
        crystal={crystal}
        initial={emptyDraft("note")}
        draftKey="named-object-test"
        session={onPage().session}
        onQueued={vi.fn()}
        onCancel={vi.fn()}
      />
    </>
  );
}

test("what is typed in a field stays when the crystal of the new record becomes known", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Opening />);
  const picker = await screen.findByRole("combobox", { name: "О чём" });
  await user.click(picker);
  await user.paste("InchTools");
  fireEvent.click(screen.getByText("кристалл известен")); // by its text: an open list hides the rest from roles
  await screen.findByRole("option", { name: /Создать объект/ });
  expect(picker).toBeInTheDocument();
  expect(picker).toHaveValue("InchTools");
});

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

test("a record of this name is there already: a press takes it, no second one is made", async () => {
  const ref = "atm:019a0000-0000-7000-8000-000000000001";
  server.use(
    http.get("*/api/v1/duplicates/candidates", ({ request }) => {
      const query = new URL(request.url).searchParams;
      // no crystal is named: the record of this name often lives in another one
      const items = query.has("crystal")
        ? []
        : [{ ref, label: "InchTools", kind: query.get("kind") ?? "", rule: "same_name" }];
      return HttpResponse.json({ items });
    }),
  );
  const { user, dialog, picker } = await openPicker();
  expect(dialog.queryByText("Уже есть")).toBeNull();
  await chooseKind(user, dialog, /^изделие/i);
  expect(await dialog.findByText("Уже есть")).toBeVisible();
  await user.click(dialog.getByRole("button", { name: /^InchTools/ }));
  expect(await screen.findByRole("button", { name: "Убрать InchTools" })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(picker).toHaveFocus());
  expect(db.records.some((row) => row.label === "InchTools")).toBe(false);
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
  const { user, dialog, picker, title, onQueued } = await openPicker();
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
  expect(onQueued).not.toHaveBeenCalled();
  // the next one ends the writing: nothing is asked, and what is typed is kept
  await user.keyboard("{Escape}");
  expect(onQueued).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(loadDraft("named-object-test")).toMatchObject({ label: "Моя незаконченная заметка", body });
});

test("the field limits the kind choices to those its template accepts", async () => {
  const { user, dialog } = await openPicker("sensor_reading");
  const group = within(dialog.getByRole("group", { name: "Вид объекта" }));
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
