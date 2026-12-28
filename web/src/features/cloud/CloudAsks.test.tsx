// «Claude просит доступ»: окно говорит до нажатия, что выдаётся; уходит ровно это; код — на странице входа; в конце —
// чем кончилось.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { server } from "../../mocks/node";
import { rightsMock } from "../../mocks/rights";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { ConnectionsSection } from "../connections/ConnectionsSection";
import type { CloudGrant, CloudSignIn } from "./api";
import { CloudAsks } from "./CloudAsks";

const made = { main: false, created_at: "2026-01-10T09:00:00Z" };
const DIARY = { id: "01900000-0000-7000-8000-0000000000ac", name: "Дневник", ...made };
const TEAM = {
  id: "01900000-0000-7000-8000-0000000000cc",
  name: "Метеостанция",
  ...made,
  remote: { sync: true },
};
const LATE = { id: "01900000-0000-7000-8000-0000000000ee", name: "Рыбалка", ...made };
const ASK: CloudSignIn = {
  id: "01900000-0000-7000-8000-0000000000bb",
  redirect_host: "claude.ai",
  client_name: "Claude",
  known: true,
  name_unverified: false,
  client_host: null,
  created_at: "2026-12-27T10:00:00+00:00",
  expires_at: "2026-12-27T10:10:00+00:00",
  age_seconds: 20,
  approved: false,
};
const GRANT: CloudGrant = {
  id: "01900000-0000-7000-8000-0000000000dd",
  kind: "sign_in",
  client_name: "Claude",
  redirect_host: "claude.ai",
  known: true,
  name_unverified: false,
  agent: "model:cloud-claude.ai-00dd",
  write: true,
  crystals: [MAIN_CRYSTAL],
  key_tail: null,
  outside: true,
  outdated: false,
  created_at: "2026-12-27T10:01:00+00:00",
  last_used_at: null,
};

/** Cloud access is on; the test changes what waits and what is granted. */
function serve() {
  const now = {
    requests: [ASK] as CloudSignIn[],
    grants: [] as CloudGrant[],
    sent: null as unknown,
  };
  server.use(
    http.get("/api/v1/cloud-access", () =>
      HttpResponse.json({
        enabled: true,
        state: "on",
        address: "https://amemo.tail0.ts.net",
        connector_url: "https://amemo.tail0.ts.net/mcp",
        action_url: null,
        detail: null,
        grants: now.grants.length,
        window_until: null,
        one_button: true,
        own_address: false,
      }),
    ),
    http.get("/api/v1/cloud-access/requests", () =>
      HttpResponse.json({ requests: now.requests, rights: rightsMock.proposal() }),
    ),
    http.get("/api/v1/cloud-access/grants", () => HttpResponse.json({ grants: now.grants, restored: [] })),
    http.post("/api/v1/cloud-access/requests/:id", async ({ request }) => {
      const sent = (await request.json()) as { decision: string };
      now.sent = sent;
      now.requests = sent.decision === "deny" ? [] : [{ ...ASK, approved: true }];
      if (sent.decision === "deny") return HttpResponse.json({ id: ASK.id, decision: "denied" });
      return HttpResponse.json({ id: ASK.id, decision: "approved", confirm: "K7M-2QX" });
    }),
  );
  return now;
}

const reread = { queryKey: ["cloud-access"] }; // what the poll does every three seconds

/** «Посмотреть» in the row of Claude, and the window it opens. */
async function look(user: UserEvent) {
  const button = await screen.findByRole("button", { name: "Посмотреть: Claude" });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  const dialog = await screen.findByRole("dialog", { name: "Доступ для Claude" });
  return { dialog, allow: within(dialog).getByRole("button", { name: "Разрешить" }) };
}

test("до нажатия видно, что выдаётся, и выдаётся то, что видно", async () => {
  db.crystals.push(DIARY, TEAM);
  const now = serve();
  const user = userEvent.setup();
  const { client } = await renderWithApp(<CloudAsks />);
  const { dialog, allow } = await look(user);
  // nothing has to be chosen: Enter allows
  await waitFor(() => expect(allow).toHaveFocus());
  expect(selectTrigger("Свои", dialog)).toHaveTextContent("Читать и писать");
  expect(within(dialog).getByText("Основной, Дневник")).toBeInTheDocument();
  expect(selectTrigger("Облачные", dialog)).toHaveTextContent(/^Читать$/);
  expect(within(dialog).getByText("Метеостанция")).toBeInTheDocument();

  await choose(user, "Отдельный кристалл", "Дневник", dialog);
  await user.click(await screen.findByRole("option", { name: "Нет" }));
  // a crystal made meanwhile stands with the others, and what the person chose stays
  db.crystals.push(LATE);
  await client.invalidateQueries(reread);
  expect(await within(dialog).findByText("Основной, Рыбалка")).toBeInTheDocument();
  expect(selectTrigger("Дневник", dialog)).toHaveTextContent("Нет");
  expect(now.sent).toBeNull();
  await user.click(allow);
  expect(await screen.findByText("K7M-2QX")).toBeInTheDocument();
  expect(now.sent).toEqual({
    decision: "approve",
    own: "service",
    cloud: "read",
    crystals: { [MAIN_CRYSTAL]: "service", [DIARY.id]: "deny", [TEAM.id]: "read", [LATE.id]: "service" },
  });
  // the window is gone, and the focus is at the code
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(screen.getByRole("region", { name: "Claude просит доступ" })).toHaveFocus());
});

test("всё на «Нет» — пускать не с чем; «Отказать» убирает просьбу", async () => {
  const now = serve();
  const user = userEvent.setup();
  await renderWithApp(<CloudAsks />);
  const { dialog, allow } = await look(user);
  await choose(user, "Свои", "Нет", dialog);
  await waitFor(() => expect(allow).toBeDisabled());
  await user.click(within(dialog).getByRole("button", { name: "Отказать" }));
  await waitFor(() => expect(now.sent).toEqual({ decision: "deny" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("button", { name: "Посмотреть: Claude" })).toBeNull();
});

test("незнакомое приложение названо адресом; старую просьбу можно только отклонить", async () => {
  const now = serve();
  now.requests = [{ ...ASK, redirect_host: "evil.example", known: false, name_unverified: true }];
  const { client } = await renderWithApp(<CloudAsks />);
  const row = (await screen.findByRole("button", { name: "Посмотреть: evil.example" })).closest("li");
  expect(row).toHaveTextContent("evil.example просит доступ");
  expect(row).toHaveTextContent("Называет себя «Claude» · имя не проверено · незнакомый адрес · начат 20 с");
  now.requests = [{ ...ASK, age_seconds: 130 }];
  await client.invalidateQueries(reread);
  expect(await screen.findByText("Запрос старше 2 минут. Начните вход снова.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Посмотреть/ })).toBeNull();
  const refuse = screen.getByRole("button", { name: "Отказать" });
  await waitFor(() => expect(refuse).toBeEnabled());
  await userEvent.setup().click(refuse);
  await waitFor(() => expect(now.sent).toEqual({ decision: "deny" }));
});

test.each([
  ["код введён, приложение пишет", [GRANT], "Готово. Claude читает и пишет."],
  ["код введён, приложение только читает", [{ ...GRANT, write: false }], "Готово. Claude только читает."],
  // an older access of the same app is not the end of this sign-in
  [
    "код не ввели",
    [{ ...GRANT, created_at: "2026-12-26T10:00:00+00:00" }],
    "Вход не завершён. Начните его снова.",
  ],
])("после кода сказано, чем кончилось: %s", async (_case, grants, said) => {
  const now = serve();
  const user = userEvent.setup();
  const { client } = await renderWithApp(<CloudAsks />);
  const { allow } = await look(user);
  await user.click(allow);
  expect(await screen.findByText("K7M-2QX")).toBeInTheDocument();
  expect(screen.getByText("Введите этот код на странице входа в браузере.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Посмотреть: Claude" })).toBeNull();
  now.requests = [];
  now.grants = grants;
  await client.invalidateQueries(reread);
  expect(await screen.findByText(said)).toBeInTheDocument();
  expect(screen.queryByText("K7M-2QX")).toBeNull();
});

test("просьба — первое в «Подключениях» и берёт фокус; у того, кто пишет в поле, не отнимает", async () => {
  const now = serve();
  now.requests = [];
  const { client } = await renderWithApp(
    <>
      <input aria-label="Поле" />
      <ConnectionsSection />
    </>,
  );
  const programs = await screen.findByRole("list", { name: "Программы на этом компьютере" });
  const field = screen.getByRole("textbox", { name: "Поле" });
  field.focus();
  now.requests = [ASK];
  await client.invalidateQueries(reread);
  const ask = await screen.findByRole("region", { name: "Claude просит доступ" });
  expect(ask.compareDocumentPosition(programs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(field).toHaveFocus();
  field.blur();
  now.requests = [{ ...ASK, id: "01900000-0000-7000-8000-0000000000b2" }];
  await client.invalidateQueries(reread);
  await waitFor(() => expect(ask).toHaveFocus());
});
