import { fireEvent, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { rememberCrystal } from "../crystals/choice";
import { QuickWrite } from "../write/QuickWrite";
import { captureScope, readQuickDrafts } from "../write/quickDrafts";

const scope = captureScope(session);

function composer(scope: string, onSaved = vi.fn(), focusSearch = vi.fn()) {
  return <QuickWrite about={null} focusSearch={focusSearch} home={{ scope, onSaved }} />;
}

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

test("the empty arrow stays in place and the search shortcut leaves the draft alone", async () => {
  const saved = vi.fn();
  const search = vi.fn();
  await renderWithApp(composer(scope, saved, search));
  const field = screen.getByRole("textbox");
  const save = screen.getByRole("button", { name: "Запомнить" });
  expect(save).toHaveAttribute("aria-disabled", "true");
  expect(save).not.toBeDisabled();
  fireEvent.click(save);
  expect(saved).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: "раз два три" } });
  expect(save).not.toHaveAttribute("aria-disabled");
  fireEvent.keyDown(field, { code: "KeyK", key: "k", ctrlKey: true });
  await waitFor(() => expect(search).toHaveBeenCalled());
  expect(field).toBeInTheDocument();
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(field).toHaveValue("");
});

test("only the current vault and login see the queue after a reload", async () => {
  const saved = vi.fn();
  server.use(http.post("*/api/v1/submit", () => HttpResponse.error()));
  const first = await renderWithApp(composer(scope, saved));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "личная мысль" } });
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await screen.findByText("Ждёт связи: 1");
  expect(saved).not.toHaveBeenCalled();
  first.unmount();
  const other = await renderWithApp(composer("vault-b/owner"));
  expect(screen.getByRole("textbox")).toHaveValue("");
  expect(screen.queryByText("Ждёт связи: 1")).toBeNull();
  other.unmount();
  await renderWithApp(composer(scope));
  expect(screen.getByRole("textbox")).toHaveValue("");
  await screen.findByText("Ждёт связи: 1");
});

test("a changed login stops a text-only send before the device or the base receives it", async () => {
  const put = vi.fn();
  server.use(
    http.put("/api/v1/drafts/:id", () => {
      put();
      return HttpResponse.error();
    }),
  );
  await renderWithApp(composer("previous login"));
  const field = screen.getByRole("textbox");
  fireEvent.change(field, { target: { value: "Личный текст" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText(/Черновик из другого кристалла или входа/);
  expect(put).not.toHaveBeenCalled();
  expect(db.submits).toBe(0);
  expect(readQuickDrafts()[0]?.text).toBe("Личный текст");
});

describe("the crystal of a new note", () => {
  const WORK = "0193b7c2-0000-7000-8000-00000000c001";
  afterEach(() => rememberCrystal(null));

  test("the composer names the cloud crystal the note goes to", async () => {
    db.crystals.push({
      id: WORK,
      name: "Работа",
      remote: {
        name: "team",
        url: "https://team.example",
        role: "member",
        sync: true,
        busy: false,
        state: "in_sync",
        error: null,
        unsent: 0,
        rejected: 0,
        diverged: 0,
        parked: 0,
        parked_reasons: [],
        incomplete: [],
        lost: 0,
        member: null,
        device: null,
        synced_at: null,
      },
      main: false,
      created_at: "2026-12-01T10:00:00Z",
    });
    rememberCrystal(WORK);
    const bodies: { crystal?: string }[] = [];
    server.use(
      http.post("*/api/v1/submit", async ({ request }) => {
        bodies.push((await request.clone().json()) as { crystal?: string });
      }),
    );
    const saved = vi.fn();
    await renderWithApp(composer(scope, saved));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "мысль для работы" } });
    expect(await screen.findByTitle("Запись пойдёт в кристалл Работа")).toHaveTextContent("Работа");
    fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(bodies.at(-1)?.crystal).toBe(WORK);
  });

  test("the personal inbox stays unnamed and the service places the note", async () => {
    db.crystals.push({
      id: WORK,
      name: "Личный приём",
      purpose: "inbox",
      main: false,
      created_at: "2026-12-01T10:00:00Z",
    });
    const bodies: { crystal?: string }[] = [];
    server.use(
      http.post("*/api/v1/submit", async ({ request }) => {
        bodies.push((await request.clone().json()) as { crystal?: string });
      }),
    );
    const saved = vi.fn();
    await renderWithApp(composer(scope, saved));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "мысль без кристалла" } });
    fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(bodies.at(-1)).not.toHaveProperty("crystal");
    expect(screen.queryByTitle("Запись пойдёт в кристалл Личный приём")).toBeNull();
  });
});
