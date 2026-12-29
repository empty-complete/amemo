import { fireEvent, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { db, newId } from "../../mocks/db";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { connectTeam, TEAM, TEAM_NAME } from "../../mocks/team";
import { DraftsOrHome } from "../../test/drafts";
import { renderWithApp } from "../../test/render";
import { rememberTarget } from "../crystals/choice";
import { QuickWrite } from "../write/QuickWrite";
import { captureScope, readQuickDrafts } from "../write/quickDrafts";
import { CaptureHome } from "./CaptureHome";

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

const reverted = (id: string, retired: string[]) =>
  HttpResponse.json({
    changeset_id: newId("task"),
    reverted: id,
    retired,
    restored: [],
    declined: [],
    skipped: [],
    links: 0,
  });

test.each(["", "Вторая мысль"])("undo restores the saved thought without replacing %j", async (next) => {
  const id = newId("task");
  const ref = newId("atm");
  const records = [{ ref, created: true }];
  server.use(
    http.post("/api/v1/submit", () =>
      HttpResponse.json({ changeset_id: id, complete: true, records, queued: [], report: {} }),
    ),
    http.post(`/api/v1/changesets/${id}/revert`, () => reverted(id, [ref])),
  );
  await renderWithApp(<CaptureHome />);
  const field = await screen.findByRole("textbox");
  const text = "Первая мысль\nПродолжение";
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  const link = await screen.findByRole("link", { name: "Первая мысль" });
  expect(link).toHaveAttribute("href", `/atom/${encodeURIComponent(ref)}`);
  if (next) fireEvent.change(field, { target: { value: next } });
  fireEvent.click(screen.getByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(link).not.toBeInTheDocument());
  expect(field).toHaveValue(next || text);
  expect(readQuickDrafts().some((d) => d.text === text && !d.delivery)).toBe(true);
});

test.each([
  { status: 409, code: "needs_connection", kept: true },
  { status: 500, code: "internal", kept: true },
  { status: 403, code: "role_forbidden", kept: false },
])("Undo after $code keeps a copy only for an uncertain reply", async ({ status, code, kept }) => {
  const saved = vi.fn();
  server.use(http.post("/api/v1/changesets/:id/revert", () => problem(status, code)));
  await renderWithApp(composer(scope, saved));
  const text = "Проверить крепление";
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  const undo = saved.mock.lastCall?.[2];
  if (typeof undo !== "function") throw new Error("Missing undo action");
  await expect(undo()).rejects.toMatchObject({ status, code });
  expect(readQuickDrafts().some((d) => d.text === text && !d.delivery)).toBe(kept);
});

test("Undo keeps the record when the browser cannot store its draft", async () => {
  const saved = vi.fn();
  const revert = vi.fn();
  server.use(
    http.post("/api/v1/changesets/:id/revert", ({ params }) => {
      revert();
      return reverted(String(params.id), []);
    }),
  );
  await renderWithApp(composer(scope, saved));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Проверить мачту" } });
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  const undo = saved.mock.lastCall?.[2];
  if (typeof undo !== "function") throw new Error("Missing undo action");
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  try {
    await expect(undo()).rejects.toThrow("quota");
    expect(revert).not.toHaveBeenCalled();
  } finally {
    full.mockRestore();
  }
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
  afterEach(() => rememberTarget(null));

  test("the field names the chosen cloud crystal and the note goes there", async () => {
    connectTeam();
    rememberTarget(TEAM);
    const bodies: { crystal?: string }[] = [];
    server.use(
      http.post("*/api/v1/submit", async ({ request }) => {
        bodies.push((await request.clone().json()) as { crystal?: string });
      }),
    );
    const saved = vi.fn();
    await renderWithApp(composer(scope, saved));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "мысль для работы" } });
    expect(await screen.findByRole("button", { name: /Куда пойдёт/ })).toHaveTextContent(TEAM_NAME);
    fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(bodies.at(-1)?.crystal).toBe(TEAM);
  });

  test("a sole cloud destination is named even without a choice", async () => {
    server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, role: "member" })));
    await renderWithApp(<DraftsOrHome />);
    expect(await screen.findByText("Основной", { selector: ".crylabel__name" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Куда пойдёт/ })).toBeNull();
  });

  test("a sole personal inbox stays unnamed and the service places the note", async () => {
    const [main] = db.crystals;
    if (!main) throw new Error("Missing main crystal");
    main.purpose = "inbox";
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
    expect(document.querySelector(".field-row .crystal-target")).toBeNull();
  });
});
