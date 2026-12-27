// «Чат просит доступ»: кристаллы и права выбирает человек, код уходит на страницу входа, в конце — чем кончилось.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { ConnectionsSection } from "../connections/ConnectionsSection";
import type { CloudCrystal, CloudGrant, CloudSignIn } from "./api";
import { CloudAsks } from "./CloudAsks";

const MAIN = { id: "01900000-0000-7000-8000-0000000000aa", name: "Основной", main: true, team: false };
const TEAM = { id: "01900000-0000-7000-8000-0000000000cc", name: "Метеостанция", main: false, team: true };
const LATE = { id: "01900000-0000-7000-8000-0000000000ee", name: "Рыбалка", main: false, team: false };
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
  crystals: [MAIN.id],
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
    crystals: [MAIN, TEAM] as CloudCrystal[],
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
      HttpResponse.json({ requests: now.requests, crystals: now.crystals }),
    ),
    http.get("/api/v1/cloud-access/grants", () => HttpResponse.json({ grants: now.grants, restored: [] })),
    http.post("/api/v1/cloud-access/requests/:id", async ({ request }) => {
      now.sent = await request.json();
      now.requests = [{ ...ASK, approved: true }];
      return HttpResponse.json({ id: ASK.id, decision: "approved", confirm: "K7M-2QX" });
    }),
  );
  return now;
}

const reread = { queryKey: ["cloud-access"] }; // what the poll does every three seconds

test("отмечены все кристаллы, главная кнопка — «Читать и писать»; снятое не возвращается", async () => {
  const now = serve();
  const user = userEvent.setup();
  const { client } = await renderWithApp(<CloudAsks />);
  expect(await screen.findByRole("checkbox", { name: "Основной" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /Метеостанция/ })).toBeChecked();
  expect(screen.getByText("Облачный кристалл: в нём могут быть записи других людей.")).toBeInTheDocument();
  expect(screen.queryByText(/Командный/)).toBeNull();
  const write = screen.getByRole("button", { name: "Читать и писать" });
  expect(write).toHaveClass("button--primary");
  expect(screen.getByRole("button", { name: "Только читать" })).toHaveClass("button--ghost");
  await waitFor(() => expect(write).toBeEnabled());
  await user.click(screen.getByRole("checkbox", { name: /Метеостанция/ }));
  // a crystal made meanwhile is ticked like the rest; the one the person unticked stays out
  now.crystals = [MAIN, TEAM, LATE];
  await client.invalidateQueries(reread);
  expect(await screen.findByRole("checkbox", { name: "Рыбалка" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /Метеостанция/ })).not.toBeChecked();
  await user.click(write);
  await waitFor(() =>
    expect(now.sent).toEqual({ decision: "approve", write: true, crystals: [MAIN.id, LATE.id] }),
  );
});

test.each([
  ["код введён, чат пишет", [GRANT], "Готово. Claude читает и пишет."],
  ["код введён, чат только читает", [{ ...GRANT, write: false }], "Готово. Claude только читает."],
  // an older access of the same chat is not the end of this sign-in
  [
    "код не ввели",
    [{ ...GRANT, created_at: "2026-12-26T10:00:00+00:00" }],
    "Вход не завершён. Начните вход в чате снова.",
  ],
])("после кода сказано, чем кончилось: %s", async (_case, grants, said) => {
  const now = serve();
  const { client } = await renderWithApp(<CloudAsks />);
  const write = await screen.findByRole("button", { name: "Читать и писать" });
  await waitFor(() => expect(write).toBeEnabled());
  await userEvent.setup().click(write);
  expect(await screen.findByText("K7M-2QX")).toBeInTheDocument();
  expect(screen.getByText("Введите этот код на странице входа в браузере.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Читать и писать" })).toBeNull();
  now.requests = [];
  now.grants = grants;
  await client.invalidateQueries(reread);
  expect(await screen.findByText(said)).toBeInTheDocument();
  expect(screen.queryByText("K7M-2QX")).toBeNull();
});

test("просьба чата — первое в «Подключениях» и берёт фокус; у того, кто пишет в поле, не отнимает", async () => {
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
  const ask = await screen.findByRole("region", { name: "Чат просит доступ" });
  expect(ask.compareDocumentPosition(programs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(field).toHaveFocus();
  field.blur();
  now.requests = [{ ...ASK, id: "01900000-0000-7000-8000-0000000000b2" }];
  await client.invalidateQueries(reread);
  await waitFor(() => expect(ask).toHaveFocus());
});
