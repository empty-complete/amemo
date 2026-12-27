import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import { SAMPLE_IDS, SAMPLE_PASSWORD } from "../../mocks/keys";
import { server } from "../../mocks/node";
import { peopleMock } from "../../mocks/people";
import { renderWithApp } from "../../test/render";
import { shownId } from "../settings/identity/api";
import Card from "./Card";
import ru from "./i18n/ru.json";

const w = ru.people.card;
beforeEach(() => peopleMock.reset());

test("not shown · «Показать»: no box is ticked, the window says one line, the card shows where it was chosen", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Card name="Анна Петрова" />);
  expect(await screen.findByText(w.not_shown)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: w.show }));
  const dialog = await screen.findByRole("dialog", { name: w.title });
  expect(within(dialog).getByText("Анна Петрова")).toBeInTheDocument();
  expect(within(dialog).getByText(w.line)).toBeInTheDocument();
  const boxes = within(dialog).getAllByRole("checkbox");
  expect(boxes.every((b) => !(b as HTMLInputElement).checked)).toBe(true);
  const go = within(dialog).getByRole("button", { name: w.show });
  expect(go).toBeDisabled();
  await user.type(within(dialog).getByRole("textbox", { name: w.about }), "Лаборатория, lab.example.org");
  await user.click(within(dialog).getByRole("checkbox", { name: "Кухня" }));
  await user.click(go);
  expect(await screen.findByText(`Кухня · ${w.waits}`)).toBeInTheDocument();
  expect(peopleMock.own.draft.about).toBe("Лаборатория, lab.example.org");
});

test("a locked secret asks for the password; «Убрать» asks one line and no password", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "locked", saved: "2026-12-24T05:02:11Z" });
  peopleMock.own.card = null;
  await renderWithApp(<Card name="Анна" />);
  await user.click(await screen.findByRole("button", { name: w.show }));
  const dialog = await screen.findByRole("dialog", { name: w.title });
  await user.click(within(dialog).getByRole("checkbox", { name: "Лаборатория" }));
  await user.click(within(dialog).getByRole("button", { name: w.show }));
  const pass = await within(dialog).findByLabelText(w.password);
  await user.type(pass, "липа-Кедр-47-ольха");
  await user.click(within(dialog).getByRole("button", { name: w.show }));
  await user.click(await screen.findByRole("button", { name: w.remove }));
  const ask = await screen.findByRole("dialog", { name: w.remove_title });
  expect(within(ask).getByText(w.remove_line)).toBeInTheDocument();
  expect(within(ask).queryByLabelText(w.password)).toBeNull();
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  await waitFor(() => expect(screen.getByText(w.not_shown)).toBeInTheDocument());
  act(() => undefined);
});

test("«Убрать» that fails says why in its window and keeps the card shown", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Card name="Анна Петрова" />);
  await user.click(await screen.findByRole("button", { name: w.show }));
  const dialog = await screen.findByRole("dialog", { name: w.title });
  await user.type(within(dialog).getByRole("textbox", { name: w.about }), "lab.example.org");
  await user.click(within(dialog).getByRole("checkbox", { name: "Кухня" }));
  await user.click(within(dialog).getByRole("button", { name: w.show }));
  server.use(
    http.post("*/api/v1/people/me/remove", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Bad", status: 400, code: "bad" },
        { status: 400, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await user.click(await screen.findByRole("button", { name: w.remove }));
  const ask = await screen.findByRole("dialog", { name: w.remove_title });
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  expect(await within(ask).findByRole("alert")).toHaveTextContent(ru.people.failed);
  expect(screen.getByRole("dialog", { name: w.remove_title })).toBeInTheDocument();
});

test("a removal that met no connection stays on the row, and «Убрать» sends it again without a password", async () => {
  const user = userEvent.setup();
  Object.assign(peopleMock.own, {
    id: "jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0",
    card: { name: null, about: null, at: "2026-12-24", gone: true },
  });
  for (const c of peopleMock.own.crystals.slice(1)) c.result = "remove";
  await renderWithApp(<Card name="Анна" />);
  expect(await screen.findByText(`${w.remove}: Кухня · ${w.waits}`)).toBeInTheDocument();
  expect(screen.queryByText(w.not_shown)).toBeNull();
  await user.click(screen.getByRole("button", { name: w.remove }));
  const ask = await screen.findByRole("dialog", { name: w.remove_title });
  expect(within(ask).queryByLabelText(w.password)).toBeNull();
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  expect(await screen.findByText(w.not_shown)).toBeInTheDocument();
  expect(screen.queryByText(`${w.remove}: Кухня · ${w.waits}`)).toBeNull();
});

test("the card of a former id is seen where it lies, and its «Убрать» goes to that one only", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "locked", id: SAMPLE_IDS.made, saved: "2026-12-24T05:02:11Z" });
  Object.assign(peopleMock.own.crystals[1] ?? {}, { former: true });
  const old = `Кухня · ${w.old}`;
  await renderWithApp(<Card name="Анна" />);
  expect(await screen.findByText(old)).toBeInTheDocument();
  expect(screen.getByText(w.not_shown)).toBeInTheDocument();
  // the server kept it (another member presented the id first): the row stays and says so
  server.use(
    http.delete("*/api/v1/people/me/former", () => HttpResponse.json(peopleMock.own), { once: true }),
  );
  const drop = () => screen.getByRole("button", { name: `${w.remove}: Кухня` });
  await user.click(drop());
  expect(await screen.findByRole("alert")).toHaveTextContent(ru.people.failed);
  // no connection yet: the removal waits, and the same «Убрать» sends it again without a window — no key signs it
  await user.click(drop());
  expect(await screen.findByText(`${w.remove}: Кухня · ${w.waits}`)).toBeInTheDocument();
  expect(screen.queryByText(old)).toBeNull();
  expect(screen.queryByRole("button", { name: w.remove })).toBeNull();
  await user.click(drop());
  expect(await screen.findByText(w.not_shown)).toBeInTheDocument();
  expect(screen.queryByText(`${w.remove}: Кухня · ${w.waits}`)).toBeNull();
});

test.each([
  ["an old card", { former: true, result: "unshow" }],
  ["an unticked crystal", { result: "unshow" }],
  ["a removal before the card was shown again", { result: "remove" }],
])("%s that waits is sent again alone: the card stays where it is shown", async (_, waiting) => {
  const user = userEvent.setup();
  Object.assign(peopleMock.own, {
    id: SAMPLE_IDS.made,
    card: { name: "Анна", about: null, at: "2026-12-24", gone: false },
  });
  Object.assign(peopleMock.own.crystals[0] ?? {}, { want: true, result: "seen" });
  Object.assign(peopleMock.own.crystals[1] ?? {}, waiting);
  await renderWithApp(<Card name="Анна" />);
  expect(await screen.findByText(`${w.remove}: Кухня · ${w.waits}`)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: `${w.remove}: Кухня` }));
  await waitFor(() => expect(screen.queryByText(`${w.remove}: Кухня · ${w.waits}`)).toBeNull());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Лаборатория")).toBeInTheDocument();
  expect(peopleMock.own.crystals[0]).toMatchObject({ want: true, result: "seen" });
  expect(peopleMock.own.card?.gone).toBe(false);
});

test("«Назвались вами» · «Это я» opens «Ввести ключ»", async () => {
  const user = userEvent.setup();
  Object.assign(peopleMock.own, { claims: 2 });
  await renderWithApp(<Card name="Анна" />);
  await user.click(await screen.findByRole("button", { name: w.me }));
  expect(await screen.findByRole("dialog", { name: "Ввести ключ" })).toBeInTheDocument();
});

test("«Раньше вы были» · «Да», then «Показать»: the window keeps the former id in the draft it signs", async () => {
  const user = userEvent.setup();
  const before = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";
  peopleMock.own.draft = { about: "", where: [], was: [before] };
  await renderWithApp(<Card name="Анна Петрова" />);
  await user.click(await screen.findByRole("button", { name: w.show }));
  const dialog = await screen.findByRole("dialog", { name: w.title });
  await user.click(within(dialog).getByRole("checkbox", { name: "Кухня" }));
  await user.click(within(dialog).getByRole("button", { name: w.show }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: w.title })).toBeNull());
  expect(peopleMock.own.draft.was).toEqual([before]);
});

test("a former id proven by its key asks nobody to put the new id on a site (read-28)", async () => {
  const [entered, said] = ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ", `${"B".repeat(42)}A`];
  peopleMock.own.draft = { about: "", where: [], was: [entered] };
  Object.assign(peopleMock.own, { proven: [entered] });
  const { unmount } = await renderWithApp(<Card name="Анна" />);
  expect(await screen.findByRole("button", { name: w.show })).toBeInTheDocument();
  expect(screen.queryByText(w.put_id)).toBeNull();
  unmount();
  peopleMock.own.draft = { about: "", where: [], was: [entered, said] };
  await renderWithApp(<Card name="Анна" />);
  expect(await screen.findByText(w.put_id)).toBeInTheDocument();
});

test("«Раньше вы были» names the former id by the beginning the Profile shows", async () => {
  const id = "K7QFxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA";
  Object.assign(peopleMock.own, { before: [{ id, name: "Анна" }] });
  await renderWithApp(<Card name="Анна" />);
  expect(await screen.findByText(`Раньше вы были: Анна · ${shownId(id).slice(0, 4)}`)).toBeInTheDocument();
});

test("«Это не я» with a key saved with a password asks for it, then refuses the claim", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "locked", saved: "2026-12-24T05:02:11Z" });
  Object.assign(peopleMock.own, {
    claims: 1,
    card: { name: "Анна", about: null, at: "2026-12-24", gone: false },
  });
  for (const c of peopleMock.own.crystals.slice(0, 1)) c.want = true;
  await renderWithApp(<Card name="Анна" />);
  await user.click(await screen.findByRole("button", { name: w.not_me }));
  await user.type(await screen.findByLabelText(w.password), "липа-Кедр-47-ольха");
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
  await renderWithApp(<Card name="Анна" />);
  await user.click(await screen.findByRole("button", { name: w.show }));
  const dialog = await screen.findByRole("dialog", { name: w.title });
  await user.click(within(dialog).getByRole("checkbox", { name: "Кухня" }));
  await user.click(within(dialog).getByRole("button", { name: w.show }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(words);
  expect(within(dialog).queryByLabelText(w.password)).toBeNull();
});

test("«Это не я» where the key is not says where it is and asks no password", async () => {
  const user = userEvent.setup();
  Object.assign(peopleMock.own, {
    claims: 1,
    card: { name: "Анна", about: null, at: "2026-12-24", gone: false },
  });
  for (const c of peopleMock.own.crystals.slice(0, 1)) c.want = true;
  refuse("deny", "key_elsewhere");
  await renderWithApp(<Card name="Анна" />);
  await user.click(await screen.findByRole("button", { name: w.not_me }));
  expect(await screen.findByRole("alert")).toHaveTextContent(w.elsewhere);
  expect(screen.queryByLabelText(w.password)).toBeNull();
});

test("a key saved with a password: «Убрать» offers it for the others too, and goes without it as well", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "locked", id: SAMPLE_IDS.made, saved: "2026-12-24T05:02:11Z" });
  const shown = () => {
    Object.assign(peopleMock.own, {
      id: SAMPLE_IDS.made,
      card: { name: "Анна", about: null, at: "2026-12-24", gone: false },
      revocable: false,
    });
    for (const c of peopleMock.own.crystals.slice(0, 1)) c.want = true;
  };
  shown();
  const { client } = await renderWithApp(<Card name="Анна" />);
  await user.click(await screen.findByRole("button", { name: w.remove }));
  let ask = await screen.findByRole("dialog", { name: w.remove_title });
  await user.type(await within(ask).findByLabelText(w.password_others), "не-тот-пароль");
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  expect(await within(ask).findByRole("alert")).toHaveTextContent(w.wrong_password);
  expect(peopleMock.own.card?.gone).toBe(false);
  await user.clear(within(ask).getByLabelText(w.password_others));
  await user.type(within(ask).getByLabelText(w.password_others), SAMPLE_PASSWORD);
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  await waitFor(() => expect(screen.getByText(w.not_shown)).toBeInTheDocument());
  expect(peopleMock.own.signed).toBe(true);

  // the field may stay empty: the servers drop the card, as before; the former password is not kept in the window
  shown();
  await act(() => client.invalidateQueries());
  await user.click(await screen.findByRole("button", { name: w.remove }));
  ask = await screen.findByRole("dialog", { name: w.remove_title });
  expect(within(ask).getByLabelText(w.password_others)).toHaveValue("");
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  await waitFor(() => expect(screen.getByText(w.not_shown)).toBeInTheDocument());
  expect(peopleMock.own.signed).toBe(false);
});

test("the removal is signed with the card: «Убрать» asks no password of a locked key", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "locked", id: SAMPLE_IDS.made, saved: "2026-12-24T05:02:11Z" });
  Object.assign(peopleMock.own, {
    id: SAMPLE_IDS.made,
    card: { name: "Анна", about: null, at: "2026-12-24", gone: false },
    revocable: true,
  });
  for (const c of peopleMock.own.crystals.slice(0, 1)) c.want = true;
  const { client } = await renderWithApp(<Card name="Анна" />);
  await user.click(await screen.findByRole("button", { name: w.remove }));
  const ask = await screen.findByRole("dialog", { name: w.remove_title });
  await waitFor(() => expect(client.getQueryData(["identity"])).toMatchObject({ key: { state: "locked" } }));
  expect(within(ask).queryByLabelText(w.password_others)).toBeNull();
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  await waitFor(() => expect(screen.getByText(w.not_shown)).toBeInTheDocument());
});

test("a server kept the card: «Убрать» asks for the password and sends the revocation", async () => {
  const user = userEvent.setup();
  Object.assign(peopleMock.own, {
    id: "jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0",
    card: { name: "Анна", about: null, at: "2026-12-24", gone: true },
  });
  for (const c of peopleMock.own.crystals.slice(0, 1)) c.result = "held";
  await renderWithApp(<Card name="Анна" />);
  expect(await screen.findByText(w.held)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: w.remove }));
  const ask = await screen.findByRole("dialog", { name: w.remove_title });
  expect(within(ask).getByRole("button", { name: w.remove })).toBeDisabled();
  await user.type(within(ask).getByLabelText(w.password), "липа-Кедр-47-ольха");
  await user.click(within(ask).getByRole("button", { name: w.remove }));
  await waitFor(() => expect(screen.queryByText(w.held)).toBeNull());
  expect(peopleMock.own.crystals[0]?.result).toBe("remove");
});
