import { fireEvent, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { rememberCrystal } from "../crystals/choice";
import { QuickWrite } from "../write/QuickWrite";

function composer(scope: string, onSaved = vi.fn(), focusSearch = vi.fn()) {
  return (
    <QuickWrite
      about={null}
      focusSearch={focusSearch}
      home={{
        scope,
        onSaved,
        dictation: (insert, disabled, busy) => (
          <>
            <button type="button" disabled={disabled} onClick={() => busy(true)}>
              Record
            </button>
            <button
              type="button"
              onClick={() => {
                insert("новые слова");
                busy(false);
              }}
            >
              Finish
            </button>
          </>
        ),
      }}
    />
  );
}

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

test("dictation inserts at the selection and only an explicit save creates a note", async () => {
  const saved = vi.fn();
  const search = vi.fn();
  await renderWithApp(composer("one", saved, search));
  const field = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "раз два три" } });
  field.setSelectionRange(4, 7);
  fireEvent.click(screen.getByText("Record"));
  const save = screen.getByRole("button", { name: "Запомнить" });
  expect(save).toBeDisabled();
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  expect(saved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Finish"));
  expect(field).toHaveValue("раз новые слова три");
  fireEvent.keyDown(field, { code: "KeyK", key: "k", ctrlKey: true });
  await waitFor(() => expect(search).toHaveBeenCalled());
  expect(field).toBeInTheDocument();
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(field).toHaveValue("");
});

test("a failed submission keeps the draft and restoring it is scoped to the current vault and login", async () => {
  const saved = vi.fn();
  server.use(http.post("*/api/v1/submit", () => HttpResponse.error()));
  const first = await renderWithApp(composer("vault-a/owner", saved));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "личная мысль" } });
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await screen.findByRole("button", { name: "Повторить" });
  expect(saved).not.toHaveBeenCalled();
  first.unmount();
  const other = await renderWithApp(composer("vault-b/owner"));
  expect(screen.getByRole("textbox")).toHaveValue("");
  expect(screen.queryByText("личная мысль")).toBeNull();
  other.unmount();
  await renderWithApp(composer("vault-a/owner"));
  expect(screen.getByRole("textbox")).toHaveValue("личная мысль");
});

describe("the crystal of a new note", () => {
  const WORK = "0193b7c2-0000-7000-8000-00000000c001";
  afterEach(() => rememberCrystal(null));

  test("with one crystal chosen the composer names it and the note goes there", async () => {
    db.crystals.push({ id: WORK, name: "Работа", main: false, created_at: "2026-12-01T10:00:00Z" });
    rememberCrystal(WORK);
    const bodies: { crystal?: string }[] = [];
    server.use(
      http.post("*/api/v1/submit", async ({ request }) => {
        bodies.push((await request.clone().json()) as { crystal?: string });
      }),
    );
    const saved = vi.fn();
    await renderWithApp(composer("one", saved));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "мысль для работы" } });
    expect(await screen.findByTitle("Запись пойдёт в кристалл Работа")).toHaveTextContent("Работа");
    fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(bodies.at(-1)?.crystal).toBe(WORK);
  });

  test("with every crystal selected the composer names the assigned inbox and delegates placement to the service", async () => {
    const bodies: { crystal?: string }[] = [];
    server.use(
      http.get("*/api/v1/crystals", () =>
        HttpResponse.json({
          crystals: [
            ...db.crystals,
            {
              id: WORK,
              name: "Личный приём",
              purpose: "inbox",
              main: false,
              atoms: 0,
              created_at: "2026-12-01T10:00:00Z",
            },
          ],
        }),
      ),
      http.post("*/api/v1/submit", async ({ request }) => {
        bodies.push((await request.clone().json()) as { crystal?: string });
      }),
    );
    const saved = vi.fn();
    await renderWithApp(composer("one", saved));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "мысль без кристалла" } });
    expect(await screen.findByTitle("Запись пойдёт в кристалл Личный приём")).toHaveTextContent(
      "Личный приём",
    );
    fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(bodies.at(-1)).not.toHaveProperty("crystal");
  });
});
