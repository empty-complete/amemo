import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { SAMPLE_PASSWORD } from "../../mocks/keys";
import { server } from "../../mocks/node";
import { peopleMock } from "../../mocks/people";
import { renderWithApp } from "../../test/render";
import { shownId } from "../settings/identity/api";
import Card from "./Card";
import ru from "./i18n/ru.json";

const w = ru.people.card;
const [LAB, KITCHEN] = ["Лаборатория", "Кухня"];
/** «Видят: Лаборатория»: a state of the card with its crystals. */
const at = (state: "seen_in" | "waits" | "leaves" | "old", crystals: string) =>
  w[state].replace("{{crystals}}", crystals);

beforeEach(() => {
  peopleMock.reset();
  db.session = { local: true };
});

/** The card is signed and seen in «Лаборатория». */
function stands(over: object = {}, card: object = {}) {
  const words = { name: "anna", about: null, site: null, link: null, at: "2026-12-24", gone: false };
  Object.assign(peopleMock.own, { card: { ...words, verified: true, ...card }, revocable: true, ...over });
  Object.assign(peopleMock.own.crystals[0] ?? {}, { want: true, result: "seen" });
}
/** The window of the card, with the name of the Profile in it. */
const dialogReady = async () => {
  const dialog = await screen.findByRole("dialog", { name: w.title });
  await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Имя" })).toHaveValue("anna"));
  return dialog;
};
/** A button of the row opens it. */
const open = async (user: UserEvent, name: string) => {
  await user.click(await screen.findByRole("button", { name }));
  return dialogReady();
};
/** «Изменить», every crystal off, «Убрать»: the window that asks. */
const askRemoval = async (user: UserEvent) => {
  const dialog = await open(user, w.edit);
  for (const on of within(dialog).getAllByRole("switch", { checked: true })) await user.click(on);
  await user.click(within(dialog).getByRole("button", { name: w.take_back }));
  return screen.findByRole("alertdialog", { name: w.remove_title });
};
const gone = (name: string, role = "dialog") =>
  waitFor(() => expect(screen.queryByRole(role, { name })).toBeNull(), { timeout: 3000 });

test("a failed first read can be retried before opening the card editor", async () => {
  const user = userEvent.setup();
  server.use(http.get("*/api/v1/people/me", () => HttpResponse.error(), { once: true }));
  await renderWithApp(<Card name="anna" />);
  await user.click(await screen.findByRole("button", { name: "Повторить" }));
  expect(await screen.findByRole("button", { name: w.show })).toBeVisible();
});

test("shown to nobody: «Показать» puts the card with the words typed there where it is switched on", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Card name="anna" />);
  expect(await screen.findByText(w.only_you)).toBeInTheDocument();
  const card = await screen.findByRole("article", { name: "Pass Card: anna" });
  expect(card.querySelector(".pcard__facts")).toHaveTextContent("Номер");
  const dialog = await open(user, w.show);
  expect(within(dialog).queryAllByRole("switch", { checked: true })).toHaveLength(0);
  expect(within(dialog).getByRole("button", { name: w.show })).toBeDisabled();
  await user.type(within(dialog).getByRole("textbox", { name: "Чем занимаетесь" }), "Гидролог");
  // the card beside the fields says it at once
  expect(await within(dialog).findByText("Гидролог")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("switch", { name: KITCHEN }));
  await user.click(within(dialog).getByRole("button", { name: w.show }));
  expect(await screen.findByText(at("waits", KITCHEN))).toBeInTheDocument();
  expect(peopleMock.own.card).toMatchObject({ name: "anna", about: "Гидролог" });
  expect(peopleMock.own.draft.about).toBeUndefined();
  expect(await within(dialog).findByRole("status")).toHaveTextContent(w.signed_now);
  expect(within(dialog).queryByRole("textbox")).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: w.done }));
  await gone(w.title);
  expect(await screen.findByText(w.signed_now, { selector: ".settings__hint" })).toBeVisible();
});

test("closing asks only after an edit and Back keeps the typed words", async () => {
  const user = userEvent.setup();
  stands();
  await renderWithApp(<Card name="anna" />);
  let dialog = await open(user, w.edit);
  expect(within(dialog).getByRole("button", { name: w.update_all })).toBeDisabled();
  await user.click(within(dialog).getByRole("button", { name: w.cancel }));
  await gone(w.title);
  expect(peopleMock.own.draft).toEqual({});

  dialog = await open(user, w.edit);
  const site = within(dialog).getByRole("textbox", { name: "Сайт" });
  await user.type(site, "javascript:alert(1)");
  expect(within(dialog).queryByText(w.not_address)).toBeNull();
  await user.tab();
  expect(within(dialog).getByText(w.not_address)).toBeInTheDocument();
  await user.clear(site);
  await user.type(site, "lab.example.org");
  await user.click(within(dialog).getByRole("button", { name: "Закрыть" }));
  expect(within(dialog).getByText("Набранное пропадёт.")).toBeInTheDocument();
  expect(peopleMock.own.draft).toEqual({});
  await user.click(within(dialog).getByRole("button", { name: "Назад" }));
  expect(within(dialog).getByRole("textbox", { name: "Сайт" })).toHaveValue("lab.example.org");
  await user.click(within(dialog).getByRole("button", { name: w.update_all }));
  await waitFor(() => expect(peopleMock.own.card?.site).toBe("lab.example.org"));
});

test("a shown card can be taken back from the profile without opening the editor", async () => {
  const user = userEvent.setup();
  stands();
  await renderWithApp(<Card name="anna" />);
  await user.click(await screen.findByRole("button", { name: w.take_back }));
  expect(await screen.findByRole("alertdialog", { name: w.remove_title })).toBeInTheDocument();
  expect(peopleMock.own.crystals[0]?.want).toBe(true);
});

test("another name is said to change everywhere and goes to the service before the signature", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  server.use(
    http.patch("*/api/v1/identity", async ({ request }) => {
      sent.push(await request.json());
      db.person.name = "anna П.";
      return HttpResponse.json(db.person);
    }),
  );
  stands();
  await renderWithApp(<Card name="anna" />);
  const dialog = await open(user, w.edit);
  await user.type(within(dialog).getByRole("textbox", { name: "Имя" }), " П.");
  expect(within(dialog).getByText("Имя изменится везде.")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: w.update_all }));
  await waitFor(() => expect(peopleMock.own.card?.name).toBe("anna П."));
  expect(sent).toEqual([{ name: "anna П.", everywhere: true }]);
});

test("a locked key asks for the password at the signature; every switch off removes the card without one", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "locked", saved: "2026-12-24T05:02:11Z" });
  peopleMock.own.card = null;
  const { client } = await renderWithApp(<Card name="anna" />);
  expect(await screen.findByText(w.unsigned)).toBeInTheDocument();
  const dialog = await open(user, w.sign);
  await user.click(within(dialog).getByRole("switch", { name: LAB }));
  await user.click(within(dialog).getByRole("button", { name: w.show }));
  await user.type(await within(dialog).findByLabelText(w.password), SAMPLE_PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: w.show }));
  expect(await screen.findByText(at("waits", LAB))).toBeInTheDocument();
  await user.click(await within(dialog).findByRole("button", { name: w.done }));
  await gone(w.title);
  // the removal was signed together with the card
  await waitFor(() => expect(client.getQueryData(["identity"])).toMatchObject({ key: { state: "locked" } }));
  const ask = await askRemoval(user);
  expect(within(ask).getByText(w.remove_line)).toBeInTheDocument();
  expect(within(ask).queryByLabelText(w.password)).toBeNull();
  expect(within(ask).queryByLabelText(w.password_others)).toBeNull();
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  expect(await screen.findByText(w.unsigned)).toBeInTheDocument();
  expect(peopleMock.own.card).toMatchObject({ gone: true });
});

test("switching off one crystal asks before removing the card and leaves the other one on", async () => {
  const user = userEvent.setup();
  stands();
  Object.assign(peopleMock.own.crystals[1] ?? {}, { want: true, result: "seen" });
  await renderWithApp(<Card name="anna" />);
  const dialog = await open(user, w.edit);
  await user.click(within(dialog).getByRole("switch", { name: KITCHEN }));
  await user.click(within(dialog).getByRole("button", { name: w.take_back }));
  expect(await screen.findByText(w.take_one.replace("{{name}}", KITCHEN))).toBeInTheDocument();
  expect(peopleMock.own.crystals[1]?.want).toBe(true);
  await user.click(within(dialog).getByRole("button", { name: w.take_back }));
  await waitFor(() => expect(peopleMock.own.crystals[1]?.want).toBe(false));
  expect(peopleMock.own.crystals[0]?.want).toBe(true);
});

test("a removal that fails says why in its window and keeps the card shown", async () => {
  const user = userEvent.setup();
  stands();
  server.use(
    http.post("*/api/v1/people/me/remove", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Bad", status: 400, code: "bad" },
        { status: 400, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<Card name="anna" />);
  const ask = await askRemoval(user);
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  expect(await within(ask).findByRole("alert")).toHaveTextContent(ru.people.failed);
  expect(screen.getByRole("alertdialog", { name: w.remove_title })).toBeInTheDocument();
  expect(peopleMock.own.card?.gone).toBe(false);
});

test("a removal that met no connection stays as a row, and «Убрать» sends it again without a password", async () => {
  const user = userEvent.setup();
  peopleMock.own.card = { name: null, about: null, at: "2026-12-24", gone: true };
  for (const c of peopleMock.own.crystals.slice(1)) c.result = "remove";
  await renderWithApp(<Card name="anna" />);
  expect(await screen.findByText(at("leaves", KITCHEN))).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: w.remove }));
  const ask = await screen.findByRole("alertdialog", { name: w.remove_title });
  expect(within(ask).queryByLabelText(w.password)).toBeNull();
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  await waitFor(() => expect(screen.queryByText(at("leaves", KITCHEN))).toBeNull());
});

test("the card of a former id is seen where it lies, and its «Убрать» goes to that one only", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "locked", saved: "2026-12-24T05:02:11Z" });
  Object.assign(peopleMock.own.crystals[1] ?? {}, { former: true });
  await renderWithApp(<Card name="anna" />);
  expect(await screen.findByText(at("old", KITCHEN))).toBeInTheDocument();
  expect(screen.getByText(w.only_you)).toBeInTheDocument();
  // the server kept it (another member presented the id first): the row stays and says so
  server.use(
    http.delete("*/api/v1/people/me/former", () => HttpResponse.json(peopleMock.own), { once: true }),
  );
  const drop = () => screen.getByRole("button", { name: `${w.remove}: ${KITCHEN}` });
  await user.click(drop());
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.people.failed);
  // no connection yet: the removal waits, and the same «Убрать» sends it again without a window — no key signs it
  await user.click(drop());
  expect(await screen.findByText(at("leaves", KITCHEN))).toBeInTheDocument();
  expect(screen.queryByText(at("old", KITCHEN))).toBeNull();
  expect(screen.queryByRole("button", { name: w.remove })).toBeNull();
  await user.click(drop());
  await waitFor(() => expect(screen.queryByText(at("leaves", KITCHEN))).toBeNull());
  expect(screen.getByText(w.only_you)).toBeInTheDocument();
});

test.each([
  ["an old card", { former: true, result: "unshow" }],
  ["a crystal switched off", { result: "unshow" }],
  ["a removal before the card was shown again", { result: "remove" }],
])("%s that waits is sent again alone: the card stays where it is shown", async (_, waiting) => {
  const user = userEvent.setup();
  stands();
  Object.assign(peopleMock.own.crystals[1] ?? {}, waiting);
  await renderWithApp(<Card name="anna" />);
  expect(await screen.findByText(at("leaves", KITCHEN))).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: `${w.remove}: ${KITCHEN}` }));
  await waitFor(() => expect(screen.queryByText(at("leaves", KITCHEN))).toBeNull());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText(at("seen_in", LAB))).toBeInTheDocument();
  expect(peopleMock.own.crystals[0]).toMatchObject({ want: true, result: "seen" });
  expect(peopleMock.own.card?.gone).toBe(false);
});

test("«Кто-то назвался вами» · «Это я» opens «Ввести ключ»", async () => {
  const user = userEvent.setup();
  Object.assign(peopleMock.own, { claims: 2 });
  await renderWithApp(<Card name="anna" />);
  await user.click(await screen.findByRole("button", { name: w.me }));
  expect(await screen.findByRole("dialog", { name: "Ввести ключ" })).toBeInTheDocument();
});

test("«Раньше вы были» names the former id as the Profile does; «Да» puts it in the draft that is signed", async () => {
  const user = userEvent.setup();
  const id = "K7QFxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA";
  stands({ before: [{ id, name: "Анна" }] });
  await renderWithApp(<Card name="anna" />);
  expect(await screen.findByText(`Раньше вы были: Анна · ${shownId(id).slice(0, 4)}`)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: w.yes }));
  const dialog = await dialogReady();
  await user.click(within(dialog).getByRole("button", { name: w.update_all }));
  expect(await within(dialog).findByText("Показана: Лаборатория")).toBeVisible();
  await user.keyboard("{Escape}");
  await gone(w.title);
  expect(await screen.findByText("Показана: Лаборатория")).toBeVisible();
  expect(peopleMock.own.draft.was).toEqual([id]);
});

test("a former id proven by its key asks nobody to put the new id on a site (read-28)", async () => {
  const [entered, said] = ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ", `${"B".repeat(42)}A`];
  peopleMock.own.draft = { where: [], was: [entered] };
  Object.assign(peopleMock.own, { proven: [entered] });
  const { unmount } = await renderWithApp(<Card name="anna" />);
  expect(await screen.findByRole("button", { name: w.show })).toBeInTheDocument();
  expect(screen.queryByText(w.put_id)).toBeNull();
  unmount();
  peopleMock.own.draft = { where: [], was: [entered, said] };
  await renderWithApp(<Card name="anna" />);
  expect(await screen.findByText(w.put_id)).toBeInTheDocument();
});

test("a card of eleven months is renewed with the same words", async () => {
  const user = userEvent.setup();
  stands({}, { at: new Date(Date.now() - 340 * 86_400_000).toISOString().slice(0, 10) });
  await renderWithApp(<Card name="anna" />);
  expect(await screen.findByText(w.year_soon)).toBeInTheDocument();
  const dialog = await open(user, w.renew);
  expect(within(dialog).getByRole("button", { name: w.update_all })).toBeEnabled();
});

test("«Не я» with a key saved with a password asks for it, then refuses the claim", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "locked", saved: "2026-12-24T05:02:11Z" });
  stands({ claims: 1 });
  await renderWithApp(<Card name="anna" />);
  await user.click(await screen.findByRole("button", { name: w.not_me }));
  await user.type(await screen.findByLabelText(w.password), SAMPLE_PASSWORD);
  await user.click(screen.getByRole("button", { name: w.not_me }));
  await waitFor(() => expect(screen.queryByRole("button", { name: w.not_me })).toBeNull());
});

const refuse = (press: "show" | "deny", code: string) =>
  server.use(
    http.post(`*/api/v1/people/me/${press}`, () =>
      HttpResponse.json(
        { type: "about:blank", title: "No", status: 409, code },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );

test.each([
  ["key_elsewhere", w.elsewhere],
  ["about_too_long", w.about_too_long],
])("«Показать» refused with %s says why and asks no password", async (code, words) => {
  const user = userEvent.setup();
  refuse("show", code);
  await renderWithApp(<Card name="anna" />);
  const dialog = await open(user, w.show);
  await user.click(within(dialog).getByRole("switch", { name: KITCHEN }));
  await user.click(within(dialog).getByRole("button", { name: w.show }));
  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent(words);
  expect(within(dialog).queryByLabelText(w.password)).toBeNull();
  if (code !== "key_elsewhere") return;
  await user.click(within(alert).getByRole("button", { name: w.enter }));
  expect(await screen.findByRole("dialog", { name: "Ввести ключ" })).toBeInTheDocument();
});

test("«Не я» where the key is not says where it is and asks no password", async () => {
  const user = userEvent.setup();
  stands({ claims: 1 });
  refuse("deny", "key_elsewhere");
  await renderWithApp(<Card name="anna" />);
  await user.click(await screen.findByRole("button", { name: w.not_me }));
  expect(await screen.findByRole("alert")).toHaveTextContent(w.elsewhere);
  expect(screen.queryByLabelText(w.password)).toBeNull();
});

test("no removal signed here: «Убрать» offers the password for the others too, and goes without it as well", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "locked", saved: "2026-12-24T05:02:11Z" });
  stands({ revocable: false });
  const { client } = await renderWithApp(<Card name="anna" />);
  let ask = await askRemoval(user);
  await user.type(await within(ask).findByLabelText(w.password_others), "не-тот-пароль");
  await user.keyboard("{Escape}");
  expect(within(ask).getByRole("alert")).toHaveTextContent("Набранное пропадёт.");
  const back = within(ask).getByRole("button", { name: "Назад" });
  expect(back).toHaveFocus();
  await user.click(back);
  expect(within(ask).getByLabelText(w.password_others)).toHaveValue("не-тот-пароль");
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  expect(await within(ask).findByRole("alert")).toHaveTextContent(w.wrong_password);
  expect(peopleMock.own.card?.gone).toBe(false);
  await user.clear(within(ask).getByLabelText(w.password_others));
  await user.type(within(ask).getByLabelText(w.password_others), SAMPLE_PASSWORD);
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  expect(await screen.findByText(w.unsigned)).toBeInTheDocument();
  expect(peopleMock.own.signed).toBe(true);
  await gone(w.remove_title, "alertdialog");

  // the field may stay empty: the servers drop the card, as before; the former password is not kept in the window
  stands({ revocable: false });
  await act(() => client.invalidateQueries());
  ask = await askRemoval(user);
  expect(within(ask).getByLabelText(w.password_others)).toHaveValue("");
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  expect(await screen.findByText(w.unsigned)).toBeInTheDocument();
  expect(peopleMock.own.signed).toBe(false);
});

test("a server kept the card: «Убрать» asks for the password and sends the revocation", async () => {
  const user = userEvent.setup();
  peopleMock.own.card = { name: "anna", about: null, at: "2026-12-24", gone: true };
  for (const c of peopleMock.own.crystals.slice(0, 1)) c.result = "held";
  await renderWithApp(<Card name="anna" />);
  expect(await screen.findByText(w.held)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: w.remove }));
  const ask = await screen.findByRole("alertdialog", { name: w.remove_title });
  expect(within(ask).getByRole("button", { name: w.remove })).toBeDisabled();
  await user.type(within(ask).getByLabelText(w.password), SAMPLE_PASSWORD);
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  await waitFor(() => expect(screen.queryByText(w.held)).toBeNull());
  expect(peopleMock.own.crystals[0]?.result).toBe("remove");
});
