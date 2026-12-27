// /new: отказ проверки приходит после окна отмены, когда под тем же ключом черновика может лежать уже другой текст.
import { useLocation, useSearch } from "@tanstack/react-router";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { ComponentProps } from "react";
import { MAIN_CRYSTAL } from "../../mocks/db";
import { server } from "../../mocks/node";
import { Route as newRoute } from "../../routes/new";
import { renderWithApp } from "../../test/render";
import { draftKey, draftsBeside, dropDraft, loadDraft, ownDraftKey, saveDraft } from "./drafts";
import { NewRecord } from "./NewRecord";
import { emptyDraft } from "./proposal";
import { flushAll, resetQueue } from "./submitQueue";

const PLAIN = draftKey("new", null);
const REASON = "Укажите источник записи";

// the address goes through the check of the real route: an id it does not know would be dropped there in silence
const address = newRoute.options.validateSearch as unknown as {
  parse: (search: unknown) => ComponentProps<typeof NewRecord>;
};
function Page() {
  const path = useLocation({ select: (location) => location.pathname });
  const search = useSearch({ strict: false });
  return path === "/new" ? <NewRecord {...address.parse(search)} /> : <p>Не здесь</p>;
}

const title = () => screen.findByRole("textbox", { name: "Заголовок" });
const drafts = () => Object.keys(window.localStorage).filter((key) => key.startsWith("amemo.draft:"));

/** «Первая запись» is sent, /new is open again within the time to undo, and the service will refuse the record. */
async function sentAndBack(from = "/new") {
  const user = userEvent.setup();
  server.use(
    http.post("/api/v1/submit", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "Rejected by the check",
          status: 422,
          code: "check_rejected",
          issues: [{ code: "template", severity: "violation", message: REASON, ref: "@x", path: "" }],
        },
        { status: 422, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const { router } = await renderWithApp(<Page />, from);
  fireEvent.change(await title(), { target: { value: "Первая запись" } });
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await screen.findByText("Не здесь");
  await act(() => router.navigate({ to: "/new" }));
  expect(await title()).toHaveValue("Первая запись");
  return { user, router };
}

/** The browser takes no drafts: its storage is full, or off, and then it gives none back either. */
function takesNoDrafts(storage: string) {
  const { getItem, setItem } = Storage.prototype;
  const stop = (key: string) => {
    if (key.startsWith("amemo.draft:")) throw new Error("no storage");
  };
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
    stop(k);
    setItem.call(this, k, v);
  });
  if (storage === "full") return;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, k: string) {
    stop(k);
    return getItem.call(this, k);
  });
}

beforeEach(() => {
  window.localStorage.clear();
  // drafts a browser did not take live in the window, past the end of a test
  for (const { id } of draftsBeside(PLAIN)) dropDraft(ownDraftKey(id));
  dropDraft(PLAIN);
});
afterEach(() => {
  vi.restoreAllMocks();
  resetQueue();
});

test("a refused record opens with its reason, and the text typed meanwhile stays", async () => {
  const { user, router } = await sentAndBack();
  fireEvent.change(await title(), { target: { value: "Вторая запись" } });
  act(flushAll);
  expect(await screen.findByText(REASON)).toBeVisible();
  expect(await title()).toHaveValue("Первая запись");
  expect(loadDraft(PLAIN)?.label).toBe("Вторая запись");
  const { draft } = address.parse(router.state.location.search);
  expect(loadDraft(ownDraftKey(draft ?? ""))?.label).toBe("Первая запись");
  // the refused text is in no record: it is not left without a question
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  await user.click(await screen.findByRole("button", { name: "Остаться" }));
  // left by another way, it comes back with its reason as soon as the plain draft holds nothing
  await act(() => router.navigate({ to: "/" }));
  saveDraft(PLAIN, emptyDraft());
  await act(() => router.navigate({ to: "/new" }));
  expect(await title()).toHaveValue("Первая запись");
  expect(screen.getByText(REASON)).toBeVisible();
});

test("the reason of a refusal reaches /new that is already open with the same text", async () => {
  const { router } = await sentAndBack();
  act(flushAll);
  expect(await screen.findByText(REASON)).toBeVisible();
  expect(await title()).toHaveValue("Первая запись");
  expect(address.parse(router.state.location.search).draft).toBeUndefined();
  expect(drafts()).toEqual([PLAIN]);
});

test("a refused record comes back for the crystal it was written for", async () => {
  const { router } = await sentAndBack(`/new?crystal=${MAIN_CRYSTAL}`);
  expect(router.state.location.search).toEqual({});
  act(flushAll);
  expect(await screen.findByText(REASON)).toBeVisible();
  await waitFor(() => expect(router.state.location.search).toMatchObject({ crystal: MAIN_CRYSTAL }));
});

test.each(["full", "off"])("a refusal loses no text in a browser whose storage is %s", async (storage) => {
  saveDraft(PLAIN, { ...emptyDraft(), label: "Старая запись" });
  takesNoDrafts(storage);
  const { router } = await sentAndBack();
  fireEvent.change(await title(), { target: { value: "Вторая запись" } });
  act(flushAll);
  expect(await screen.findByText(REASON)).toBeVisible();
  expect(await title()).toHaveValue("Первая запись");
  await act(() => router.navigate({ to: "/" }));
  await act(() => router.navigate({ to: "/new" }));
  expect(await title()).toHaveValue("Вторая запись");
  expect(screen.queryByText(REASON)).toBeNull();
});
