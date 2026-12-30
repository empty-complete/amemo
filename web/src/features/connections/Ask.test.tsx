// «Claude просит доступ»: the window says before the press what is given, exactly that is given, and the code for the
// sign-in page stands in one place.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { cloudMock } from "../../mocks/access";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { appsPage, press, resetApps, sentFromHere, signedIn } from "../../test/apps";
import { choose, selectTrigger } from "../../test/select";

const made = { main: false, created_at: "2026-01-10T09:00:00Z" };
const DIARY = { id: "01900000-0000-7000-8000-0000000000ac", name: "Дневник", ...made };
const TEAM = {
  id: "01900000-0000-7000-8000-0000000000cc",
  name: "Метеостанция",
  ...made,
  remote: { sync: true },
};
const LATE = { id: "01900000-0000-7000-8000-0000000000ee", name: "Рыбалка", ...made };

beforeEach(() => {
  cloudMock.open();
  cloudMock.window();
});
afterEach(resetApps);

/** «Посмотреть» of the request, and the window it opens. */
async function look(user: UserEvent, name = "Claude") {
  await press(user, `Посмотреть, ${name}`);
  const dialog = await screen.findByRole("dialog", { name: `Доступ для ${name}` });
  return { dialog, allow: within(dialog).getByRole("button", { name: "Разрешить" }) };
}

test("what stands in the window is given; the code is there, and goes when it was typed", async () => {
  db.crystals.push(DIARY, TEAM);
  const { id } = cloudMock.ask();
  const user = userEvent.setup();
  const sent = sentFromHere();
  const { reread } = await appsPage();
  const { dialog, allow } = await look(user);
  // nothing has to be chosen: Enter allows
  await waitFor(() => expect(allow).toHaveFocus());
  expect(selectTrigger("Свои", dialog)).toHaveTextContent("Читать и писать");
  expect(selectTrigger("Облачные", dialog)).toHaveTextContent(/^Читать$/);
  await choose(user, "Отдельный кристалл", "Дневник", dialog);
  await user.click(await screen.findByRole("option", { name: "Нет" }));
  // a crystal made meanwhile stands with the others, and what the person chose stays
  db.crystals.push(LATE);
  await reread();
  expect(await within(dialog).findByText("Основной, Рыбалка")).toBeInTheDocument();
  expect(sent).toEqual([]);
  await user.click(allow);
  expect(await within(dialog).findByText("K7M-2QX")).toBeInTheDocument();
  expect(sent).toEqual([
    [
      `cloud-access/requests/${id}`,
      {
        decision: "approve",
        own: "service",
        cloud: "read",
        crystals: { [MAIN_CRYSTAL]: "service", [DIARY.id]: "deny", [TEAM.id]: "read", [LATE.id]: "service" },
      },
    ],
  ]);
  // closed, the window leaves the code to the page
  await user.click(within(dialog).getByRole("button", { name: "Закрыть" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getAllByText("K7M-2QX")).toHaveLength(1);
  cloudMock.typed(id);
  await reread();
  expect(await screen.findByText("Подключено: Claude Cloud")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("K7M-2QX")).toBeNull());
});

test("× does not drop a choice: the foot asks, and once it is given nothing is lost", async () => {
  cloudMock.ask();
  const user = userEvent.setup();
  await appsPage();
  const { dialog, allow } = await look(user);
  await choose(user, "Свои", /^Читать$/, dialog);
  await user.click(within(dialog).getByRole("button", { name: "Закрыть" }));
  expect(within(dialog).getByText("Выбор пропадёт.")).toBeInTheDocument();
  expect(allow).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Назад" }));
  expect(selectTrigger("Свои", dialog)).toHaveTextContent(/^Читать$/);
  await user.click(within(dialog).getByRole("button", { name: "Разрешить" }));
  await within(dialog).findByText("K7M-2QX");
  await user.click(within(dialog).getByRole("button", { name: "Закрыть" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("nobody typed the code: an older access of the same site is not its end", async () => {
  db.access.grants = [signedIn(1)];
  const { id } = cloudMock.ask();
  const user = userEvent.setup();
  const { reread } = await appsPage();
  const { dialog, allow } = await look(user);
  await user.click(allow);
  await within(dialog).findByText("K7M-2QX");
  cloudMock.decide(id, { decision: "deny" });
  await reread();
  expect(await screen.findByText("Вход не завершён")).toBeInTheDocument();
  expect(screen.queryByText(/^Подключено: /)).toBeNull();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("all on «Нет»: nothing to allow; «Отказать» takes the request away", async () => {
  cloudMock.ask();
  const user = userEvent.setup();
  await appsPage();
  const { dialog, allow } = await look(user);
  await choose(user, "Свои", "Нет", dialog);
  await waitFor(() => expect(allow).toBeDisabled());
  await user.click(within(dialog).getByRole("button", { name: "Отказать" }));
  expect(await screen.findByText("Claude не видит записи")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("Claude просит доступ")).toBeNull());
  expect(cloudMock.asks()).toEqual([]);
});

test("an app amemo does not know is called by its address, whatever it says of itself", async () => {
  cloudMock.ask({ redirect_host: "evil.example", known: false, name_unverified: true });
  const user = userEvent.setup();
  await appsPage();
  const { dialog, allow } = await look(user, "evil.example");
  expect(dialog).toHaveTextContent("Имя не проверено");
  expect(dialog).not.toHaveTextContent("Claude");
  // Enter does not let it in by chance
  expect(allow).not.toHaveFocus();
});

test("a request that is too old can only be taken away, and without a word", async () => {
  cloudMock.ask({ age_seconds: 130 });
  const user = userEvent.setup();
  await appsPage();
  expect(await screen.findByText("Прошло больше 2 минут. Начните вход снова")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Посмотреть/ })).toBeNull();
  await press(user, "Убрать, Claude");
  await waitFor(() => expect(cloudMock.asks()).toEqual([]));
  await waitFor(() => expect(screen.queryByText("Claude просил доступ")).toBeNull());
  expect(screen.queryByText("Claude не видит записи")).toBeNull();
});

test("a request stands above the families and takes the focus, but not from who types", async () => {
  const { reread } = await appsPage();
  const field = document.body.appendChild(document.createElement("input"));
  onTestFinished(() => field.remove());
  act(() => field.focus());
  cloudMock.ask();
  await reread();
  const ask = await screen.findByRole("button", { name: "Посмотреть, Claude" });
  const family = screen.getByRole("button", { name: "Claude" });
  expect(ask.compareDocumentPosition(family) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(field).toHaveFocus();
  act(() => field.blur());
  cloudMock.ask({ redirect_host: "chatgpt.com", client_name: "ChatGPT" });
  await reread();
  await screen.findByRole("button", { name: "Посмотреть, ChatGPT" });
  await waitFor(() => expect(document.activeElement).toHaveClass("apps__asks"));
});
