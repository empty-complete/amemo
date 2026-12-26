// Settings, Profile: «Имя» and «Мой id» (review of PR 230: C9, C10, C13, C14, M11, M12, M26, M28).
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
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
  expect(await within(region).findByText("Анна Петрова", { selector: "dd" })).toBeInTheDocument();
});

test("a name kept in this browser is never sent by itself: it waits in the field until Enter", async () => {
  asLocal();
  localStorage.setItem(LEGACY, "Аня");
  const user = userEvent.setup();
  const region = await profile();
  const field = within(region).getByRole("textbox", { name: "Имя" });
  await vi.waitFor(() => expect(field).toHaveValue("Аня"));
  expect(within(region).getByText(/Имя из этого браузера/)).toBeInTheDocument();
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

test("with a token on a shared service the owner's person is not the reader's: browser name, no «Мой id»", async () => {
  server.use(
    http.get("*/api/v1/session", () =>
      HttpResponse.json({ ...session, agent: "person:bob", person: { uid: db.person.uid, name: "Анна" } }),
    ),
  );
  localStorage.setItem(`amemo.profile.name:${JSON.stringify([session.base, "person:bob"])}`, "Боря");
  const user = userEvent.setup();
  const region = await profile();
  const field = within(region).getByRole("textbox", { name: "Имя" });
  await vi.waitFor(() => expect(field).toHaveValue("Боря"));
  expect(within(region).queryByText("Мой id")).not.toBeInTheDocument();
  expect(await within(region).findByText("bob", { selector: "dd" })).toBeInTheDocument();
  await user.clear(field);
  await user.type(field, "Борис{Enter}");
  expect(localStorage.getItem(`amemo.profile.name:${JSON.stringify([session.base, "person:bob"])}`)).toBe(
    "Борис",
  );
  expect(db.person.name).toBe("anna");
});

test("«Это я на другой машине»: Enter only asks, the question names the current id, another person's id is refused", async () => {
  asLocal();
  const user = userEvent.setup();
  const region = await profile();
  const current = db.person.uid;
  expect(await within(region).findByText(current)).toBeInTheDocument();
  await user.click(within(region).getByRole("button", { name: "Это я на другой машине" }));
  const form = within(region).getByRole("form", { name: "Это я на другой машине" });
  const field = within(form).getByRole("textbox", { name: "id с другой машины" });
  expect(field).toHaveFocus();
  await user.type(field, "anna");
  expect(within(form).getByRole("alert")).toHaveTextContent("Это не id");
  await user.clear(field);
  await user.type(field, "0193b000-0000-7000-8000-0000000000b0{Enter}{Enter}");
  expect(within(form).getByText(new RegExp(`Сейчас: ${current}`))).toBeInTheDocument();
  expect(db.person.uid).toBe(current);
  await user.click(within(form).getByRole("button", { name: "Заменить id" }));
  expect(await within(form).findByText("Этот id здесь принадлежит другому человеку.")).toBeInTheDocument();
  const mine = "0193c111-0000-7000-8000-0000000000c1";
  await user.clear(field);
  await user.type(field, `${mine}{Enter}`);
  await user.click(within(form).getByRole("button", { name: "Заменить id" }));
  await vi.waitFor(() => expect(db.person.uid).toBe(mine));
  expect(await within(region).findByText(mine)).toBeInTheDocument();
  expect(within(region).getByText(/Готово: здесь вы тот же человек/)).toBeInTheDocument();
});

test("a cloud crystal that knows another id is named, with what to do", async () => {
  asLocal();
  server.use(
    http.post("*/api/v1/identity/adopt", () =>
      HttpResponse.json(
        { type: "about:blank", title: "x", status: 409, code: "identity_remote", crystals: ["Проект"] },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const user = userEvent.setup();
  const region = await profile();
  await within(region).findByText(db.person.uid);
  await user.click(within(region).getByRole("button", { name: "Это я на другой машине" }));
  const form = within(region).getByRole("form", { name: "Это я на другой машине" });
  await user.type(within(form).getByRole("textbox"), "0193c111-0000-7000-8000-0000000000c2{Enter}");
  await user.click(within(form).getByRole("button", { name: "Заменить id" }));
  expect(await within(form).findByRole("alert")).toHaveTextContent(
    "Сначала отключите «Проект». Вернуться можно только по новому приглашению.",
  );
});

test("an id that cannot be read says why and offers a retry", async () => {
  asLocal();
  server.use(
    http.get("*/api/v1/identity", () =>
      HttpResponse.json(
        { type: "about:blank", title: "x", status: 503, code: "db_unavailable" },
        { status: 503, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const region = await profile();
  const row = await within(region).findByRole("alert");
  expect(within(row).getByRole("button", { name: "Повторить" })).toBeInTheDocument();
});
