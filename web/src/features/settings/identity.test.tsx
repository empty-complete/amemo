// Settings, Profile: «Имя» (review of PR 230: C9, C10, C13, M11, M12). «Личный ключ» —
// identity/Identity.test.tsx.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { peopleMock } from "../../mocks/people";
import { renderWithApp } from "../../test/render";
import { SettingsView } from "./SettingsView";

const LEGACY = `amemo.profile.name:${JSON.stringify([session.base, session.agent])}`;
const asLocal = () =>
  server.use(
    http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true, person: db.person })),
  );

afterEach(() => localStorage.clear());

async function profile() {
  await renderWithApp(<SettingsView />);
  return screen.getByRole("region", { name: "Профиль" });
}

test("on the local service the name is the service's: saved on Enter, «Вы вошли как» shows it", async () => {
  asLocal();
  const user = userEvent.setup();
  const region = await profile();
  const field = within(region).getByRole("textbox", { name: "Имя" });
  await vi.waitFor(() => expect(field).toHaveValue("anna"));
  await user.clear(field);
  await user.type(field, "  Анна Петрова {Enter}");
  await vi.waitFor(() => expect(db.person.name).toBe("Анна Петрова"));
  expect(field).toHaveValue("Анна Петрова");
  expect(await within(region).findByText("Анна Петрова", { selector: ".setvalue" })).toBeInTheDocument();
});

test("a saved name is compared with the one on the Pass Card at once: «Имя изменилось» needs no reload", async () => {
  asLocal();
  server.use(
    http.get("*/api/v1/people/me", () =>
      HttpResponse.json({ ...peopleMock.own, name_changed: db.person.name !== "anna" }),
    ),
  );
  const user = userEvent.setup();
  const region = await profile();
  const field = within(region).getByRole("textbox", { name: "Имя" });
  await vi.waitFor(() => expect(field).toHaveValue("anna"));
  await user.type(field, " П.{Enter}");
  expect(await within(region).findByText("Имя изменилось")).toBeInTheDocument();
});

test("a name kept in this browser is never sent by itself: it waits in the field until Enter", async () => {
  asLocal();
  localStorage.setItem(LEGACY, "Аня");
  const user = userEvent.setup();
  const region = await profile();
  const field = within(region).getByRole("textbox", { name: "Имя" });
  await vi.waitFor(() => expect(field).toHaveValue("Аня"));
  expect(within(region).getByText(/Имя с этого устройства/)).toBeInTheDocument();
  await user.click(field);
  await user.tab();
  expect(db.person.name).toBe("anna");
  expect(localStorage.getItem(LEGACY)).toBe("Аня");
  await user.click(field);
  await user.keyboard("{Enter}");
  await vi.waitFor(() => expect(db.person.name).toBe("Аня"));
  expect(localStorage.getItem(LEGACY)).toBeNull();
});

test("Esc cancels an edit of the name and leaves the field as it was", async () => {
  asLocal();
  const user = userEvent.setup();
  const region = await profile();
  const field = within(region).getByRole("textbox", { name: "Имя" });
  await vi.waitFor(() => expect(field).toHaveValue("anna"));
  await user.type(field, "x");
  await user.keyboard("{Escape}");
  expect(field).toHaveValue("anna");
  expect(screen.getByRole("region", { name: "Профиль" })).toBeInTheDocument();
});

test("a name the service refuses says «Это имя не подходит.» under the field (F11)", async () => {
  asLocal();
  server.use(
    http.patch("*/api/v1/identity", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Bad request", status: 400, code: "bad_request" },
        { status: 400, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const user = userEvent.setup();
  const region = await profile();
  const field = within(region).getByRole("textbox", { name: "Имя" });
  await vi.waitFor(() => expect(field).toHaveValue("anna"));
  await user.clear(field);
  await user.type(field, "Анна{Enter}");
  expect(await within(region).findByText("Это имя не подходит.")).toBeInTheDocument();
  expect(db.person.name).toBe("anna");
});

test("a hidden character in the name: one short line, without the code of the character", async () => {
  asLocal();
  server.use(
    http.patch("*/api/v1/identity", () =>
      HttpResponse.json(
        { type: "about:blank", title: "hidden", status: 400, code: "hidden_character" },
        { status: 400, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const user = userEvent.setup();
  const region = await profile();
  const field = within(region).getByRole("textbox", { name: "Имя" });
  await vi.waitFor(() => expect(field).toHaveValue("anna"));
  await user.clear(field);
  await user.type(field, "Ан\u200dна{Enter}");
  expect(await within(region).findByText("Уберите скрытый знак.")).toBeInTheDocument();
  expect(db.person.name).toBe("anna");
});

test("with a token on a shared service the owner's card and key are not the reader's: only a browser name", async () => {
  server.use(
    http.get("*/api/v1/session", () =>
      HttpResponse.json({ ...session, agent: "person:bob", person: { uid: db.person.uid, name: "Анна" } }),
    ),
  );
  localStorage.setItem(`amemo.profile.name:${JSON.stringify([session.base, "person:bob"])}`, "Боря");
  const user = userEvent.setup();
  const { client } = await renderWithApp(<SettingsView />);
  const region = screen.getByRole("region", { name: "Профиль" });
  const field = within(region).getByRole("textbox", { name: "Имя" });
  await vi.waitFor(() => expect(field).toHaveValue("Боря"));
  expect(await within(region).findByText("bob", { selector: ".setvalue" })).toBeInTheDocument();
  // everything that was asked has come: what is not here now does not come later
  await vi.waitFor(() => expect(client.isFetching()).toBe(0));
  expect(within(region).queryByRole("article", { name: /^Pass Card/ })).toBeNull();
  expect(within(region).queryByRole("button", { name: "Изменить" })).toBeNull();
  expect(within(region).queryByText("Личный ключ")).toBeNull();
  await user.clear(field);
  await user.type(field, "Борис{Enter}");
  expect(localStorage.getItem(`amemo.profile.name:${JSON.stringify([session.base, "person:bob"])}`)).toBe(
    "Борис",
  );
  expect(db.person.name).toBe("anna");
});
