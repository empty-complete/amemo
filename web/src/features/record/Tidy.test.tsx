// «Поправить оформление» в «⋯» записи: видно сразу, а служба узнаёт об этом после окна отмены.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { db } from "../../mocks/db";
import { writeLog } from "../../mocks/handlers-d";
import { connectTeam, TEAM } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { draftKey, saveDraft } from "../write/drafts";
import { emptyDraft } from "../write/proposal";
import { flushAll, resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { RecordPage } from "./RecordPage";

const N1 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";
const ROW = { name: "Поправить оформление" };

function writeBody(body: string) {
  const view = db.views[N1];
  if (view) view.payload = { ...view.payload, body: { ru: body } } as never;
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("heading", { level: 1 });
  await user.click(await screen.findByRole("button", { name: "Ещё" }));
}

const items = () => document.querySelectorAll(".prose li").length;

beforeEach(() => writeBody("Проверено:\n• болты\n• сварка"));
afterEach(() => {
  resetQueue();
  window.localStorage.clear();
});

test("the tidied text is shown at once, and the service hears of it after the time to undo", async () => {
  const user = userEvent.setup();
  const ui = (
    <>
      <RecordPage recordRef={N1} view="human" />
      <UndoToasts />
    </>
  );
  await renderWithApp(ui, `/atom/${N1}`);
  await openMenu(user);
  await user.click(await screen.findByRole("menuitem", ROW));
  expect(await screen.findByText("Оформление поправлено")).toBeInTheDocument();
  await waitFor(() => expect(items()).toBe(2));
  await user.click(await screen.findByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(items()).toBe(0));
  flushAll();
  expect(writeLog).toEqual([]);

  await openMenu(user);
  await user.click(await screen.findByRole("menuitem", ROW));
  await screen.findByText("Оформление поправлено");
  flushAll(); // past the time to undo
  await waitFor(() => expect(db.views[N1]?.revision).toBe(2));
  expect(writeLog).toEqual(["tidy 1"]);
  await waitFor(() => expect(items()).toBe(2));
});

test.each<[string, () => void, string]>([
  ["the text is tidy", () => writeBody("Проверено:\n\n- болты\n- сварка"), "Перенести в папку"],
  [
    "a typed text waits",
    () => saveDraft(draftKey("edit", N1), { ...emptyDraft(), body: "Отвес" }),
    "Перенести в папку",
  ],
  [
    "the crystal is a cloud one",
    () => {
      connectTeam();
      db.placement[N1] = TEAM;
    },
    "Своя версия",
  ],
])("the line is not in the menu when %s", async (_when, arrange, other) => {
  arrange();
  const user = userEvent.setup();
  await renderWithApp(<RecordPage recordRef={N1} view="human" />, `/atom/${N1}`);
  await openMenu(user);
  await screen.findByRole("menuitem", { name: other });
  expect(screen.queryByRole("menuitem", ROW)).toBeNull();
});
