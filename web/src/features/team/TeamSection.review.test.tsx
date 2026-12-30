// The repairs of the reading of net-3 (_specs-in/briefs/review-access.md): «Отозвать» names what came from that
// computer (F1, rights-2), «Закрыть прежние» waits for the tokens and keeps the unticked ones (F2, rights-4), the
// number of «Вошли за 7 дней» is the number removed (F9), limits in the words of the action (F11), one choice — one
// token for an agent (F12), a token for an agent looks different (rights-8).
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, HttpResponse, http } from "msw";
import main from "../../i18n/ru.json";
import { server } from "../../mocks/node";
import { connectTeam, DEVICE, ME, TEAM, team } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import dialogs from "./i18n/ru.json";
import { TeamSection } from "./TeamSection";

const W = { ...main.team.section, ...dialogs.team.section };
const BORIS = "0193b7c2-0000-7000-8000-00000000a002";
const PHONE = "0193b7c2-0000-7000-8000-00000000d002";
const AGENT = "0193b7c2-0000-7000-8000-00000000d0a1";
const ROUTE = "/api/v1/crystals/:id/team";
const problem = (status: number, code: string) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const admin = () =>
  renderWithApp(<TeamSection place={{ kind: "remote", crystal: TEAM }} teamRole="admin" me={ME} />);

/** The laptop in use joined by the phone's device invitation; the phone also gave a token for an agent. */
function fromPhone(marked: boolean) {
  const laptop = team.tokens.find((tk) => tk.id === DEVICE) as Record<string, unknown>;
  Object.assign(laptop, { via: PHONE, ...(marked ? { current: true } : {}) });
  team.tokens.push({
    id: AGENT,
    person: ME,
    device: "Agent · Codex",
    created_at: "2026-12-03T10:00:00Z",
    last_used_at: null,
    revoked_at: null,
    via: PHONE,
    agent: true,
    ...(marked ? { current: false } : {}),
  });
  if (marked) for (const tk of team.tokens) tk.current ??= false;
}

async function revokePhone(user: ReturnType<typeof userEvent.setup>) {
  const own = await screen.findByRole("region", { name: W.devices });
  await user.click(await within(own).findByRole("button", { name: `${W.revoke}: телефон` }));
  return screen.findByRole("alertdialog");
}

test("«Отозвать» names what came from that computer, boxes on, and closes them together; never the one in use", async () => {
  const user = userEvent.setup();
  fromPhone(true);
  const sent: string[][] = [];
  server.use(
    http.post(`${ROUTE}/tokens/revoke`, async ({ request }) => {
      const { tokens } = (await request.json()) as { tokens: string[] };
      sent.push(tokens);
      return HttpResponse.json({ tokens: [], invitations_deleted: 0 });
    }),
  );
  connectTeam({ role: "admin" });
  await admin();
  const dialog = await revokePhone(user);
  const together = within(dialog).getByRole("group", { name: W.together });
  expect(within(together).getByRole("checkbox", { name: "Агент · Codex" })).toBeChecked();
  // the laptop in use came from the phone too, but it is never offered
  expect(within(dialog).queryByRole("checkbox", { name: "ноутбук" })).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: W.revoke }));
  await waitFor(() => expect(sent).toEqual([[PHONE, AGENT]]));
});

test("«Отозвать» with a box taken off closes only the phone", async () => {
  const user = userEvent.setup();
  fromPhone(true);
  connectTeam({ role: "admin" });
  await admin();
  const dialog = await revokePhone(user);
  await user.click(within(dialog).getByRole("checkbox", { name: "Агент · Codex" }));
  await user.click(within(dialog).getByRole("button", { name: W.revoke }));
  await waitFor(() => expect(team.tokens.find((tk) => tk.id === PHONE)?.revoked_at).toBeTruthy());
  expect(team.tokens.find((tk) => tk.id === AGENT)?.revoked_at).toBeNull();
});

test("«Отозвать» where the computer in use is not known offers nothing that may be it", async () => {
  const user = userEvent.setup();
  fromPhone(false);
  connectTeam({ role: "admin" });
  await admin();
  const dialog = await revokePhone(user);
  expect(within(dialog).queryByRole("group", { name: W.together })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: W.revoke }));
  await waitFor(() => expect(team.tokens.find((tk) => tk.id === PHONE)?.revoked_at).toBeTruthy());
  expect(team.tokens.find((tk) => tk.id === DEVICE)?.revoked_at).toBeNull();
  expect(team.tokens.find((tk) => tk.id === AGENT)?.revoked_at).toBeNull();
});

test("a token for an agent has its own icon in the list", async () => {
  fromPhone(true);
  connectTeam({ role: "admin" });
  await admin();
  const own = await screen.findByRole("region", { name: W.devices });
  const agents = await screen.findByRole("group", { name: W.agents });
  const row = (await within(agents).findByText("Codex")).closest("li") as HTMLElement;
  expect(within(own).queryByText("Codex")).toBeNull();
  expect(within(own).getByText(`· ${W.here}`)).toBeVisible();
  expect(row.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("agent");
  const laptop = within(own).getByText("ноутбук").closest("li") as HTMLElement;
  expect(laptop.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("device");
});

test("«Закрыть прежние» waits for the tokens: a failed list says so with «Повторить», then all are closed", async () => {
  const user = userEvent.setup();
  let fail = true;
  const close: string[][] = [];
  server.use(
    http.get(`${ROUTE}/tokens`, ({ request }) => {
      if (fail && new URL(request.url).searchParams.get("all") === "true") return problem(503, "unreachable");
      const all = new URL(request.url).searchParams.get("all") === "true";
      return HttpResponse.json({
        tokens: all ? team.tokens : team.tokens.filter((x) => x.person === ME),
        device_invitations: [],
      });
    }),
    http.post(`${ROUTE}/invitations`, async ({ request }) => {
      const body = (await request.json()) as { close?: string[] };
      close.push(body.close ?? []);
      return HttpResponse.json(
        {
          id: "0193b7c2-0000-7000-8000-00000000e009",
          role: null,
          member: BORIS,
          created_by: ME,
          created_at: "2026-12-26T10:00:00Z",
          expires_at: "2026-12-27T10:00:00Z",
          used_at: null,
          used_by: null,
          code: "c0de",
          link: null,
        },
        { status: 201 },
      );
    }),
  );
  connectTeam({ role: "admin" });
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  const boris = (await within(members).findByText("Борис")).closest("li") as HTMLElement;
  await user.click(within(boris).getByRole("button", { name: "Действия: Борис" }));
  await user.click(await screen.findByRole("menuitem", { name: W.add_device }));
  const dialog = within(await screen.findByRole("dialog", { name: W.add_device }));
  const add = dialog.getByRole("button", { name: W.add_device });
  expect(add).toBeDisabled();
  fail = false;
  await user.click(await dialog.findByRole("button", { name: dialogs.team.retry }));
  // the late answer brings «рабочий»: it is closed although its box was never seen before
  expect(await dialog.findByRole("checkbox", { name: "рабочий" })).toBeChecked();
  await waitFor(() => expect(add).toBeEnabled());
  await user.click(add);
  await waitFor(() => expect(close).toEqual([["0193b7c2-0000-7000-8000-00000000d003"]]));
  await screen.findByText("c0de");
  await user.keyboard("{Escape}");
  expect(await screen.findByText(W.lost_code)).toBeVisible();
});

test("«Вошли за 7 дней» counts the members fetched when the window opens", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  const menu = await within(members).findByRole("button", { name: "Действия: Борис" });
  // Глеб joins through Борис after the list was shown
  team.members.push({
    uid: "0193b7c2-0000-7000-8000-00000000a003",
    name: "Глеб",
    agent: "person:gleb",
    role: "reader",
    joined_at: new Date().toISOString(),
    invited_by: BORIS,
    removed_at: null,
    removed_by: null,
    tokens: 1,
  });
  await user.click(menu);
  await user.click(await screen.findByRole("menuitem", { name: W.remove }));
  const dialog = await screen.findByRole("alertdialog", { name: "Исключить «Борис»?" });
  expect(
    await within(dialog).findByRole("checkbox", { name: "Исключить и вошедших по приглашению за 7 дней: 1" }),
  ).not.toBeChecked();
});

async function agentButton(user: ReturnType<typeof userEvent.setup>) {
  const create = await screen.findByRole("button", { name: W.create });
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
  await user.type(await screen.findByRole("textbox", { name: W.agent_name }), "Claude");
  return screen.getByRole("button", { name: W.create_key });
}

test("limits speak of the action: an invitation and a token for an agent", async () => {
  const user = userEvent.setup();
  server.use(
    http.post(`${ROUTE}/invitations`, () => problem(409, "too_many")),
    http.post(`${ROUTE}/tokens`, () => problem(409, "too_many")),
  );
  connectTeam({ role: "admin" });
  await admin();
  const invitations = await screen.findByRole("region", { name: W.invitations });
  await user.click(within(invitations).getByRole("button", { name: new RegExp(W.invite) }));
  const dialog = await screen.findByRole("dialog", { name: W.invite });
  await user.click(within(dialog).getByRole("button", { name: W.create_link }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(W.invite_too_many);
  await user.click(within(dialog).getByRole("button", { name: dialogs.team.cancel }));
  await user.click(await agentButton(user));
  expect(await screen.findByText(W.ai_too_many)).toBeInTheDocument();
});

test("a used invitation says so", async () => {
  const user = userEvent.setup();
  server.use(http.post(`${ROUTE}/invitations`, () => problem(409, "used")));
  connectTeam({ role: "admin" });
  await admin();
  const invitations = await screen.findByRole("region", { name: W.invitations });
  await user.click(within(invitations).getByRole("button", { name: new RegExp(W.invite) }));
  const dialog = await screen.findByRole("dialog", { name: W.invite });
  await user.click(within(dialog).getByRole("button", { name: W.create_link }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(dialogs.team.error.used);
});

test("one choice — one token for an agent: a second choice while the first runs is dropped", async () => {
  const user = userEvent.setup();
  let made = 0;
  server.use(
    http.post(`${ROUTE}/tokens`, async () => {
      made += 1;
      await delay(300);
      return HttpResponse.json(
        { token: "amt_mock-token-for-ai", token_id: AGENT, name: "Claude", device: "AI · Claude" },
        { status: 201 },
      );
    }),
  );
  connectTeam({ role: "admin" });
  await admin();
  const issue = await agentButton(user);
  await user.dblClick(issue);
  const token = await screen.findByText("amt_mock-token-for-ai");
  expect(token.closest('[role="dialog"]')).toHaveTextContent(W.token_once);
  expect(made).toBe(1);
});
