// Requirement L1: quick capture keeps the thought's exact text and its own language, whatever the interface says.
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import { TopBar } from "../../app/shell/TopBar";
import { server } from "../../mocks/node";
import { continueFromList } from "../../test/drafts";
import { renderWithApp } from "../../test/render";
import { readQuickDrafts } from "./quickDrafts";
import { titleOf } from "./title";

vi.mock("../map/MapCanvas", () => ({ default: () => null }));

const accepted = {
  changeset_id: "fixture",
  complete: true,
  records: [{ ref: "atm:fixture" }],
  queued: [],
  report: {},
};
type Sent = { proposals: { payload: Record<string, Record<string, string>> }[]; client_key: string };

afterEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  await act(async () => {
    await i18n.changeLanguage("ru");
  });
});

function capture(requests: Sent[], answer: () => Response = () => HttpResponse.json(accepted)) {
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      requests.push((await request.json()) as Sent);
      return answer();
    }),
  );
}

async function openCapture() {
  fireEvent.keyDown(window, { code: "KeyN", ctrlKey: true });
  return within(await screen.findByRole("dialog")).getByRole("textbox");
}

test("the field has the focus with the first render of its window, before any frame", async () => {
  await renderWithApp(<TopBar />);
  vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
  expect(await openCapture()).toHaveFocus();
});

const NFD = "Кафе\u0301 у моста\n\n  второй абзац, e\u0301 и пробелы  \n";
const EN = "Check the mast  \n\n  after the wind, cafe\u0301 ";
const MIXED = "Проверить API endpoint после deploy";

test.each([
  ["Russian NFD under the English interface", "en", NFD, "ru"],
  ["English under the Russian interface", "ru", EN, "en"],
  ["mixed note, mostly Cyrillic, under English", "en", MIXED, "ru"],
])("%s is sent verbatim in its own slot", async (_name, ui, text, slot) => {
  const requests: Sent[] = [];
  capture(requests);
  await act(async () => {
    await i18n.changeLanguage(ui);
  });
  await renderWithApp(<TopBar />);
  const field = await openCapture();
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(requests).toHaveLength(1));
  const payload = requests[0]?.proposals[0]?.payload;
  expect(payload?.body).toEqual({ [slot]: text });
  expect(payload?.label).toEqual({ [slot]: titleOf(text.trim()) });
  // the code points themselves, not only what they look like
  expect([...(payload?.body?.[slot] ?? "")].map((c) => c.codePointAt(0))).toEqual(
    [...text].map((c) => c.codePointAt(0)),
  );
});

test("an interface switch before saving and a reload do not move the draft to another slot", async () => {
  const requests: Sent[] = [];
  capture(requests);
  await act(async () => {
    await i18n.changeLanguage("en");
  });
  const first = await renderWithApp(<TopBar />);
  const field = await openCapture();
  fireEvent.change(field, { target: { value: "12:30" } }); // no letters: the opening interface decides
  fireEvent.keyDown(field, { key: "Escape" });
  expect(readQuickDrafts()).toMatchObject([{ text: "12:30", lang: "en" }]);
  first.unmount();
  cleanup();
  await act(async () => {
    await i18n.changeLanguage("ru");
  });
  // reopened from the drafts list, in the home capture field
  const { field: reopened } = await continueFromList("12:30");
  expect(reopened).toHaveValue("12:30");
  fireEvent.keyDown(reopened, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]?.proposals[0]?.payload.body).toEqual({ en: "12:30" });
});

test("a rejected submission keeps the exact draft; the retry sends the same text, slot and key", async () => {
  const requests: Sent[] = [];
  let reject = true;
  capture(requests, () =>
    reject
      ? HttpResponse.json(
          { type: "about:blank", title: "Rejected", code: "check_rejected", status: 422, issues: [] },
          { status: 422, headers: { "content-type": "application/problem+json" } },
        )
      : HttpResponse.json(accepted),
  );
  await act(async () => {
    await i18n.changeLanguage("en");
  });
  await renderWithApp(<TopBar />);
  const field = await openCapture();
  fireEvent.change(field, { target: { value: NFD } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(requests).toHaveLength(1));
  await screen.findByRole("alert");
  expect(readQuickDrafts()).toMatchObject([{ text: NFD }]);
  // the person switches the interface and retries
  await act(async () => {
    await i18n.changeLanguage("ru");
  });
  reject = false;
  fireEvent.keyDown(within(screen.getByRole("dialog")).getByRole("textbox"), { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(requests).toHaveLength(2));
  const [a, b] = requests;
  expect(b?.proposals[0]?.payload.body).toEqual({ ru: NFD });
  expect(b?.proposals[0]?.payload).toEqual(a?.proposals[0]?.payload);
  expect(b?.client_key).toBe(a?.client_key);
});
