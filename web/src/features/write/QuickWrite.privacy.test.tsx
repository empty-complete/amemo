import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { api } from "../../api/client";
import { TopBar } from "../../app/shell/TopBar";
import { server } from "../../mocks/node";
import { continueFromList, DraftsOrHome } from "../../test/drafts";
import cases from "../../test/quick-privacy.json";
import { renderWithApp } from "../../test/render";
import { publicText, readQuickDrafts } from "./quickDrafts";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

test.each(cases)("%s agrees with the service privacy contract", (_name, text, expected) => {
  expect(publicText(text)).toBe(expected);
});

async function openCapture() {
  await userEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  return within(await screen.findByRole("dialog")).getByRole("textbox");
}

/** A draft is reopened from the drafts list: it opens in the home capture field. */
async function reopenDraft(name: string) {
  return (await continueFromList(name)).field;
}

const original = "  <\u0085PRİVATE>paper kite</prıvate>Garden  \n\n  Path<\u001cprivate>blue paint";
const visible = "  Garden  \n\n  Path";
const publish = "Запомнить без скрытого текста";
const saved = "Открытая часть в кристалле, исходник в черновиках.";
const accepted = {
  changeset_id: "fixture",
  complete: true,
  records: [{ ref: "atm:fixture" }],
  queued: [],
  report: {},
};

test.each(["confirmed", "offline"])("only explicit public copy reaches transport, %s", async (outcome) => {
  const requests: unknown[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      requests.push(await request.json());
      return outcome === "offline" ? HttpResponse.error() : HttpResponse.json(accepted);
    }),
  );
  const first = await renderWithApp(<TopBar />);
  const field = await openCapture();
  fireEvent.change(field, { target: { value: original } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  expect(requests).toHaveLength(0);
  await userEvent.click(screen.getByRole("button", { name: "Оставить в браузере" }));
  const [stored] = readQuickDrafts();
  expect(stored?.text).toBe(original);
  first.unmount();
  await reopenDraft("Garden");
  expect(requests).toHaveLength(0);
  await userEvent.click(screen.getByRole("button", { name: publish }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests).toMatchObject([
    {
      proposals: [
        {
          target: "atom",
          // English words under the Russian interface keep their own slot (requirement L1).
          payload: {
            label: { en: "Garden" },
            summary_plain: { en: "Garden" },
            body: { en: visible },
          },
        },
      ],
      links: [],
    },
  ]);
  expect(JSON.stringify(requests)).not.toMatch(/paper kite|blue paint|private|pr[İı]vate/i);
  if (outcome === "confirmed") await screen.findByText(saved);
  else await screen.findByRole("alert");
  expect(readQuickDrafts()).toMatchObject([
    {
      id: stored?.id,
      text: original,
      delivery: outcome === "confirmed" ? "published" : "unconfirmed",
    },
  ]);
  // A page reload brings the original back for both outcomes: a saved public copy from the drafts list, an
  // unconfirmed one in the home field, where it is still the current draft.
  cleanup();
  if (outcome === "confirmed") expect(await reopenDraft("Garden")).toHaveValue(original);
  else {
    await renderWithApp(<DraftsOrHome />);
    expect(await screen.findByRole("textbox", { name: "Записать мысль" })).toHaveValue(original);
  }
  expect(requests).toHaveLength(1);
});

test("a private_removed acknowledgement retains an unexpected original and explains it after reload", async () => {
  const post = vi.spyOn(api, "POST");
  const text = "Paper garden";
  server.use(
    http.post("/api/v1/submit", () =>
      HttpResponse.json({
        ...accepted,
        warnings: [
          { code: "private_removed", severity: "warning", message: "Fixture warning", path: "body.ru" },
        ],
      }),
    ),
  );
  const first = await renderWithApp(<TopBar />);
  const field = await openCapture();
  fireEvent.change(field, { target: { value: text } });
  const [stored] = readQuickDrafts();
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(readQuickDrafts()).toMatchObject([{ id: stored?.id, text, delivery: "published" }]);
  expect(screen.getByText(saved)).toBeVisible();
  first.unmount();
  const retained = await reopenDraft("Скрытый черновик");
  expect(retained).toHaveValue(text);
  expect(screen.getByText(saved)).toBeVisible();
  expect(screen.getByRole("button", { name: publish })).toBeDisabled();
  fireEvent.change(retained, { target: { value: `${text}.` } });
  fireEvent.keyDown(retained, { key: "Enter", ctrlKey: true });
  expect(post).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: publish })).toBeDisabled();
});
