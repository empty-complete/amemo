import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { writeLog } from "../../mocks/handlers-d";
import { server } from "../../mocks/node";
import { onPage } from "../../test/onPage";
import { renderWithApp } from "../../test/render";
import { type Asking, RefField } from "./fields";
import { emptyDraft, type FormField } from "./proposal";
import { RecordEditor } from "./RecordEditor";

const field: FormField = {
  key: "tests",
  path: "links.tests",
  label: { ru: "Проверяет", en: "Tests" },
  type: "record",
};
const ONE = "atm:01a292a2-77b1-7888-8989-000000000009";
const TWO = "atm:01a292a2-77b1-7888-8989-000000000010";

/** begin: this person may write there. */
function Host({ begin }: { begin?: Asking["begin"] }) {
  const [value, setValue] = useState<string[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  return (
    <>
      <RefField
        f={field}
        value={value}
        labels={labels}
        onChange={(v, l) => {
          setValue(v);
          setLabels(l);
        }}
        asking={begin && { waits: [], begin, open: () => {}, drop: () => {} }}
      />
      <button type="button">После поля</button>
    </>
  );
}

test("after a pick the empty list closes and the rest of the page stays readable", async () => {
  const user = userEvent.setup();
  // the only record: once picked, the list for the empty query is empty
  server.use(
    http.get("*/api/v1/suggest", () =>
      HttpResponse.json([{ ref: ONE, target: "atom", kind_or_class: "hypothesis", label: "Клей держит" }]),
    ),
  );
  await renderWithApp(<Host />);
  const box = screen.getByRole("combobox", { name: "Проверяет" });
  expect(box).toHaveAttribute("placeholder", "+ Запись");
  await user.type(box, "Кле");
  await user.click(await screen.findByRole("option", { name: "Клей держит" }));
  expect(await screen.findByText("Клей держит")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  expect(box).not.toHaveAttribute("placeholder");
  // nothing hides the page from a screen reader: the button after the field is still in the tree
  expect(screen.getByRole("button", { name: "После поля" })).toBeInTheDocument();
});

test("a pick closes the list, so Tab adds nothing from under the pointer", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("*/api/v1/suggest", () =>
      HttpResponse.json([
        { ref: ONE, target: "atom", kind_or_class: "hypothesis", label: "Клей держит" },
        { ref: TWO, target: "atom", kind_or_class: "hypothesis", label: "Клей не держит" },
      ]),
    ),
  );
  await renderWithApp(<Host />);
  await user.type(screen.getByRole("combobox", { name: "Проверяет" }), "Кле");
  await user.click(await screen.findByRole("option", { name: "Клей держит" }));
  expect(await screen.findByRole("button", { name: "Убрать Клей держит" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  await user.tab();
  expect(screen.queryByRole("button", { name: "Убрать Клей не держит" })).toBeNull();
});

test("two records with one name are told apart by their first line, the others are not read", async () => {
  const user = userEvent.setup();
  const THREE = "atm:01a292a2-77b1-7888-8989-000000000011";
  const read: string[] = [];
  server.use(
    http.get("*/api/v1/suggest", () =>
      HttpResponse.json([
        { ref: ONE, target: "atom", kind_or_class: "question", label: "Чем крепить мачту?" },
        { ref: TWO, target: "atom", kind_or_class: "question", label: "Чем крепить мачту?" },
        { ref: THREE, target: "atom", kind_or_class: "question", label: "Чем красить мачту?" },
      ]),
    ),
    http.get("*/api/v1/records/:ref", ({ params }) => {
      read.push(String(params.ref));
      const text = params.ref === ONE ? "Хомутом или болтом\nДалее" : "Под ветром до 20 м/с";
      return HttpResponse.json({
        ref: String(params.ref),
        target: "atom",
        revision: 1,
        payload: { kind: "question", body: { ru: text } },
        status: "draft",
        review_state: "none",
        recorded_at: "2026-12-20T10:00:00Z",
        agent: "person:ann",
        sources: [],
        open_items: [],
      });
    }),
  );
  await renderWithApp(<Host />);
  await user.type(screen.getByRole("combobox", { name: "Проверяет" }), "Чем");
  expect(await screen.findByRole("option", { name: /Хомутом или болтом$/ })).toBeInTheDocument();
  expect(await screen.findByRole("option", { name: /Под ветром до 20 м\/с$/ })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Чем красить мачту?" })).toBeInTheDocument();
  expect([...new Set(read)].sort()).toEqual([ONE, TWO]);
});

test("a record that is not there is begun by a press or Enter, never by leaving the field", async () => {
  const user = userEvent.setup();
  const begin = vi.fn();
  server.use(
    http.get("*/api/v1/suggest", () =>
      HttpResponse.json([{ ref: ONE, target: "atom", kind_or_class: "hypothesis", label: "Клей держит" }]),
    ),
  );
  await renderWithApp(<Host begin={begin} />);
  const box = screen.getByRole("combobox", { name: "Проверяет" });
  /** The last row of the list, lit by the arrows. */
  const last = async () => {
    await screen.findByRole("option", { name: "Клей держит" });
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(screen.getByRole("option", { name: "Новая запись: «Кле»" })).toHaveAttribute("data-focused");
  };
  await user.click(box);
  // an empty name begins nothing: the row comes with the first letter
  await screen.findByRole("option", { name: "Клей держит" });
  expect(screen.queryByRole("option", { name: /^Новая запись/ })).toBeNull();
  await user.type(box, "Кле");
  await last();
  await user.tab();
  expect(screen.getByRole("button", { name: "После поля" })).toHaveFocus();
  expect(begin).not.toHaveBeenCalled();
  expect(box).toHaveValue("Кле");
  await user.click(box);
  await last();
  await user.keyboard("{Enter}");
  expect(begin.mock.calls).toEqual([["Кле", []]]);
  expect(box).toHaveValue("");
});

/** The page of a new record: its crystal is known a moment after it opens. */
function Opening() {
  const [crystal, setCrystal] = useState<string>();
  const [{ session }] = useState(() => onPage());
  return (
    <>
      <button type="button" onClick={() => setCrystal("01a2b523-8cb7-73cb-b224-7656183dc93b")}>
        кристалл известен
      </button>
      <RecordEditor
        crystal={crystal}
        initial={emptyDraft("note")}
        draftKey="ref-field-test"
        session={session}
        onQueued={vi.fn()}
        onCancel={vi.fn()}
      />
    </>
  );
}
/** A name typed in «О чём» of a new record. */
async function named() {
  const user = userEvent.setup();
  await renderWithApp(<Opening />);
  const picker = await screen.findByRole("combobox", { name: "О чём" });
  await user.click(picker);
  await user.paste("InchTools");
  return { user, picker };
}
const NEW_ONE = { name: "Новая запись: «InchTools»" };

test("what is typed in a field stays when the crystal of the new record becomes known", async () => {
  const { picker } = await named();
  // By its text: an open list hides the rest of the page from roles.
  fireEvent.click(screen.getByText("кристалл известен"));
  await screen.findByRole("option", NEW_ONE);
  expect(picker).toBeInTheDocument();
  expect(picker).toHaveValue("InchTools");
});

test("Escape closes subject suggestions and keeps their query without cancelling the note", async () => {
  const { user, picker } = await named();
  await screen.findByRole("option", NEW_ONE);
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
  expect(await screen.findByRole("option", NEW_ONE)).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(picker).toHaveAttribute("aria-expanded", "false"));
  await user.tab();
  expect(screen.getByRole("combobox", { name: "Теги" })).toHaveFocus();
  expect(screen.queryByRole("button", { name: /InchTools/ })).toBeNull();
  expect(writeLog).toHaveLength(0);
});
