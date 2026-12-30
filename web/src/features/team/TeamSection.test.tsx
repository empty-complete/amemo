// «Токены» и «Кто приглашает» in «Команда» (spec «Доступ», «Команда»): a member sees only their own invitations, the
// box «Вошли за 7 дней» is there and goes when there are no such people, an older server says «Сервер старее.».
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import main from "../../i18n/ru.json";
import { SAMPLE_IDS } from "../../mocks/keys";
import { server } from "../../mocks/node";
import { connectTeam, ME, TEAM, team } from "../../mocks/team";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { chooseValue, selectTrigger } from "../../test/select";
import about from "../crystals/about/i18n/ru.json";
import { shownId } from "../settings/identity/api";
import { allSent } from "../write/submitQueue";
import dialogs from "./i18n/ru.json";
import { TeamSection } from "./TeamSection";

const W = { ...main.team.section, ...dialogs.team.section };
const BORIS = "0193b7c2-0000-7000-8000-00000000a002";
const GLEB = "0193b7c2-0000-7000-8000-00000000a003";
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

function gleb(joined: string) {
  team.members.push({
    uid: GLEB,
    name: "Глеб",
    agent: "person:gleb",
    role: "reader",
    joined_at: joined,
    invited_by: BORIS,
    invited_by_name: "Борис",
    removed_at: null,
    removed_by: null,
    tokens: 1,
  });
}

const admin = () =>
  renderWithApp(<TeamSection place={{ kind: "remote", crystal: TEAM }} teamRole="admin" me={ME} />);

async function memberAction(user: ReturnType<typeof userEvent.setup>, members: HTMLElement, name: string) {
  await user.click(await within(members).findByRole("button", { name: "Действия: Борис" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}

const page = (owner: string, name: string) => ({
  crystal: { id: TEAM, name: "Метеостанция" },
  about: null,
  chosen: [],
  topics: [],
  records: 3,
  owner: { uid: owner, name },
  hash: "0123456789abcdef",
  role: "admin",
  kept: true,
});

test("member portraits, search over twenty people and confirmation before self-demotion", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  Object.assign(team.members[1] ?? {}, { role: "admin", id: SAMPLE_IDS.made });
  for (let i = 0; i < 19; i++) gleb(day(i));
  for (const [i, member] of team.members.entries()) {
    if (member.uid === GLEB) member.uid = `0193b7c2-0000-7000-8000-00000000b${String(i).padStart(3, "0")}`;
  }
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  await waitFor(() => expect(members.querySelectorAll("canvas.pface")).toHaveLength(21));
  await user.type(within(members).getByRole("searchbox"), "Анна");
  expect(within(members).queryByText("Борис")).toBeNull();
  await chooseValue(user, "Роль: Анна", "member", members);
  const ask = await screen.findByRole("alertdialog", { name: W.step_down });
  expect(team.members[0]?.role).toBe("admin");
  await user.click(within(ask).getByRole("button", { name: W.step_yes }));
  await waitFor(() => expect(team.members[0]?.role).toBe("member"));
});

/** What the server names to a member who is not an administrator. */
const only = (uid: string) => {
  team.members = team.members.filter((m) => m.uid === uid || m.invited_by === uid);
};

test("a member at «Приглашают: все» sees their own invitations and the people they invited", async () => {
  team.passOn = true;
  gleb(day(1));
  only(BORIS);
  team.invitations = [
    {
      id: "0193b7c2-0000-7000-8000-00000000e002",
      role: "reader",
      member: null,
      created_by: BORIS,
      created_at: "2026-12-20T10:00:00Z",
      expires_at: "2099-12-27T10:00:00Z",
      used_at: null,
      used_by: null,
    },
  ];
  connectTeam();
  await renderWithApp(<TeamSection place={{ kind: "remote", crystal: TEAM }} teamRole="member" me={BORIS} />);
  const members = await screen.findByRole("region", { name: W.members });
  // the role is a word, nothing here changes it
  expect(within(members).getByText("Глеб").closest("li")).toHaveTextContent(/приглашение: Борис.*Читатель$/);
  expect(within(members).getByText("Борис").closest("li")).toHaveTextContent(/с 5 декабря.*Участник$/);
  expect(within(members).getAllByRole("button")).toHaveLength(1);
  expect(within(members).getByRole("button", { description: W.members_admin_only })).toBeVisible();
  const invitations = await screen.findByRole("region", { name: W.invitations });
  // a role not above one's own: a member gives reader or member, never administrator
  await userEvent.click(within(invitations).getByRole("button", { name: W.invite }));
  const dialog = await screen.findByRole("dialog", { name: W.invite });
  await userEvent.click(selectTrigger(W.invite_role, dialog));
  expect(await screen.findByRole("option", { name: W.invite_member })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: W.invite_admin })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(within(dialog).getByRole("button", { name: dialogs.team.cancel }));
  expect(await within(invitations).findAllByRole("button", { name: W.invite_menu })).toHaveLength(1);
  expect(screen.queryByRole("switch", { name: W.who_invites })).not.toBeInTheDocument();
});

test("at «Приглашают: администраторы» a member sees themselves and their devices", async () => {
  connectTeam();
  only(BORIS);
  await renderWithApp(<TeamSection place={{ kind: "remote", crystal: TEAM }} teamRole="member" me={BORIS} />);
  const mark = await screen.findByRole("button", { description: W.members_admin_only });
  expect(mark).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText(W.members_admin_only)).toHaveAttribute("role", "tooltip");
  expect(screen.queryByRole("region", { name: W.invitations })).not.toBeInTheDocument();
  expect(await screen.findByRole("region", { name: W.my_devices })).toBeInTheDocument();
});

test("a member sees all of their devices, the one with a key too", async () => {
  connectTeam();
  team.tokens = [{ ...team.tokens[0], key: SAMPLE_IDS.made }];
  await renderWithApp(<TeamSection place={{ kind: "remote", crystal: TEAM }} teamRole="member" me={ME} />);
  await screen.findByText(W.agents_empty);
  const mine = within(screen.getByRole("region", { name: W.my_devices }));
  expect(await mine.findByText("ноутбук")).toBeVisible();
  expect(mine.queryByText(W.devices_empty)).toBeNull();
});

test("days without the year, «вы здесь» in the place of the time", async () => {
  connectTeam({ role: "admin" });
  const now = new Date();
  const soon = new Date(now.getTime() + 7 * 86_400_000);
  Object.assign(team.members[0] ?? {}, { joined_at: now.toISOString() });
  Object.assign(team.members[1] ?? {}, { joined_at: "2025-12-05T10:00:00Z" });
  Object.assign(team.invitations[0] ?? {}, { expires_at: soon.toISOString() });
  Object.assign(team.tokens[0] ?? {}, { current: true });
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  const words = (at: Date) => at.toLocaleDateString("ru", { day: "numeric", month: "long" });
  // the owner is told in the same line, without the name that stands above it
  expect(await within(members).findByText(`Владелец · с ${words(now)}`)).toBeVisible();
  expect(within(members).getByText(/^с 5 декабря 2025/)).toBeVisible();
  expect(await screen.findByText(`До ${words(soon)}`)).toBeVisible();
  const row = (await screen.findByText(`· ${W.here}`)).closest("li");
  expect(row?.querySelector("time")).toBeNull();
  expect(row).toHaveTextContent(/^ноутбук · вы здесьАннаОтозвать$/);
});

test.each([
  ["off as the window opens: the others stay", false],
  ["on: they go too", true],
])("removal: the box «Вошли за 7 дней», %s", async (_name, ticked) => {
  const user = userEvent.setup();
  gleb(day(1));
  connectTeam({ role: "admin" });
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  expect(await within(members).findByText(/приглашение: Борис/)).toBeInTheDocument();
  await memberAction(user, members, W.remove);
  const dialog = await screen.findByRole("alertdialog", { name: "Исключить «Борис»?" });
  const box = within(dialog).getByRole("checkbox", {
    name: "Исключить и вошедших по приглашению за 7 дней: 1",
  });
  expect(box).not.toBeChecked();
  // who goes too stands in the window, not in a hint
  expect(within(dialog).getByText("Глеб").closest('[role="tooltip"]')).toBeNull();
  if (ticked) await user.click(box);
  await user.click(within(dialog).getByRole("button", { name: W.remove }));
  await waitFor(() => expect(team.members.find((m) => m.uid === BORIS)?.removed_at).toBeTruthy());
  expect(!!team.members.find((m) => m.uid === GLEB)?.removed_at).toBe(ticked);
});

test("removal: nobody joined within 7 days — no box", async () => {
  const user = userEvent.setup();
  gleb(day(30));
  connectTeam({ role: "admin" });
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  await memberAction(user, members, W.remove);
  const dialog = await screen.findByRole("alertdialog", { name: "Исключить «Борис»?" });
  expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: W.remove }));
  await waitFor(() => expect(team.members.find((m) => m.uid === BORIS)?.removed_at).toBeTruthy());
  expect(team.members.find((m) => m.uid === GLEB)?.removed_at).toBeFalsy();
});

test("an administrator sets «Приглашают» and sees recent log entries", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  await admin();
  const invitations = await screen.findByRole("group", { name: W.invitations });
  await user.click(await within(invitations).findByRole("switch", { name: W.who_invites }));
  await waitFor(() => expect(team.passOn).toBe(true));
  expect(await screen.findByRole("region", { name: W.log })).toBeInTheDocument();
});

test("agent access protects the name and the key until the key itself is copied", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  await admin();
  const group = await screen.findByRole("group", { name: W.agents });
  await within(group).findByText(W.agents_empty);
  const create = within(group).getByRole("button", { name: W.create });
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
  const issue = await screen.findByRole("button", { name: W.create_key });
  expect(issue).toBeDisabled();
  await user.type(screen.getByRole("textbox", { name: W.agent_name }), "Weather");
  await user.keyboard("{Escape}");
  expect(screen.getByText("Набранное пропадёт.").closest(".modal__foot")).not.toBeNull();
  expect(screen.getByDisplayValue("Weather")).toBeVisible();
  await user.click(await screen.findByRole("button", { name: "Назад" }));
  expect(screen.getByRole("button", { name: W.create_key })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: W.create_key }));
  const key = await screen.findByText("amt_mock-token-for-ai");
  const shown = within(key.closest('[role="dialog"]') as HTMLElement);
  expect(shown.getByText("https://team.example.org/mcp")).toBeVisible();
  // the key stands whole, and only copying it is filled
  expect(key.closest(".fld")).not.toBeNull();
  expect(shown.getByRole("button", { name: W.copy })).toHaveClass("button--primary");
  expect(shown.getByRole("button", { name: W.finish })).toHaveClass("button--outline");
  await user.click(shown.getByRole("button", { name: W.copy_address }));
  await shown.findByText(W.address_copied);
  await user.click(shown.getByRole("button", { name: W.finish }));
  expect(shown.getByText(W.lost_key)).toBeVisible();
  await user.click(shown.getByRole("button", { name: "Назад" }));
  await user.click(shown.getByRole("button", { name: W.copy }));
  await shown.findByText(W.copied);
  const leave = holdLeaving();
  await user.click(shown.getByRole("button", { name: W.finish }));
  expect(key.closest(".modal-overlay")).toHaveAttribute("inert");
  await leave.done();
  expect(document.body).not.toHaveTextContent("amt_mock-token-for-ai");
  await user.click(create);
  const reopened = within(await screen.findByRole("dialog", { name: W.agent_access }));
  expect(reopened.getByRole("textbox", { name: W.agent_name })).toHaveValue("");
  expect(document.body).not.toHaveTextContent("amt_mock-token-for-ai");
  await user.click(reopened.getByRole("button", { name: "Закрыть" }));
  await leave.done();
  expect(await within(group).findByText("Weather")).toBeVisible();
  await user.click(within(group).getByRole("button", { name: "Отозвать: Weather" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(confirm).toHaveTextContent(W.revoke_agent);
  await user.click(within(confirm).getByRole("button", { name: W.revoke }));
  await waitFor(() => expect(confirm.closest(".modal-overlay")).toHaveAttribute("inert"));
  await leave.done();
  await waitFor(() => expect(within(group).queryByText("Weather")).toBeNull());
});

test("Undo keeps the invitation and pagehide sends a queued cancellation with keepalive", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  const { unmount } = await admin();
  const invitations = within(await screen.findByRole("group", { name: W.invitations }));
  const cancel = async () => {
    await user.click(await invitations.findByRole("button", { name: W.invite_menu }));
    await user.click(await screen.findByRole("menuitem", { name: W.cancel_invite }));
    expect(await invitations.findByText(W.cancelled)).toBeVisible();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  };
  await cancel();
  await user.click(invitations.getByRole("button", { name: W.restore }));
  expect(team.invitations).toHaveLength(1);
  await cancel();
  unmount();
  const fetch = vi.spyOn(globalThis, "fetch");
  try {
    fireEvent(window, new Event("pagehide"));
    await allSent();
    expect(team.invitations).toHaveLength(0);
    const sent = fetch.mock.calls.find(([r]) => r instanceof Request && r.method === "DELETE");
    expect(sent?.[0]).toMatchObject({ keepalive: true });
  } finally {
    fetch.mockRestore();
  }
});

test("large groups show five devices and five events before opening the full lists", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  for (let i = 0; i < 6; i++) {
    const id = `0193b7c2-0000-7000-8000-00000000f00${i}`;
    team.tokens.push({ ...team.tokens[0], id, device: `Desk ${i}` });
    team.log.push({ ...team.log[0], id: 100 + i });
  }
  await admin();
  const devices = within(await screen.findByRole("region", { name: W.devices }));
  const all = await devices.findByRole("button", { name: new RegExp(W.all_devices) });
  expect(devices.getAllByRole("listitem")).toHaveLength(5);
  await user.click(all);
  const dialog = await screen.findByRole("dialog", { name: W.all_devices });
  expect(within(dialog).getAllByRole("listitem")).toHaveLength(team.tokens.length);
  await user.keyboard("{Escape}");
  const log = within(await screen.findByRole("region", { name: W.log }));
  expect(log.getAllByRole("listitem")).toHaveLength(5);
  await user.click(log.getByRole("button", { name: W.all_log }));
  const full = await screen.findByRole("dialog", { name: W.all_log });
  expect(within(full).getAllByRole("listitem")).toHaveLength(team.log.length);
  expect(within(full).getAllByRole("group").length).toBeGreaterThan(1);
});

test("an older server: no new buttons, «Сервер старее.»", async () => {
  team.passOn = null;
  connectTeam({ role: "admin" });
  await admin();
  expect(await screen.findByText(dialogs.team.error.server_old)).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: W.agents })).not.toBeInTheDocument();
  expect(screen.queryByRole("switch", { name: W.who_invites })).not.toBeInTheDocument();
});

test("«Назначить владельцем»: an administrator who is not the owner becomes one; no button without a page", async () => {
  const user = userEvent.setup();
  const asked: unknown[] = [];
  Object.assign(team.members[1] ?? {}, { role: "admin" });
  server.use(
    http.get(`/api/v1/crystals/${TEAM}/about`, () => HttpResponse.json(page(ME, "Анна"))),
    http.put(`/api/v1/crystals/${TEAM}/about/owner`, async ({ request }) => {
      asked.push(await request.json());
      return HttpResponse.json(page(BORIS, "Борис"));
    }),
  );
  connectTeam({ role: "admin" });
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  await memberAction(user, members, about.about.make_owner);
  const dialog = await screen.findByRole("alertdialog", { name: "Сделать владельцем: Борис?" });
  expect(asked).toEqual([]);
  expect(within(dialog).getByText("Вы перестанете быть владельцем.")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Передать" }));
  await waitFor(() => expect(asked).toEqual([{ uid: BORIS }]));
  expect(await within(members).findByRole("status")).toHaveTextContent("Новый владелец: Борис");
});

test.each([
  { password: "липа-Кедр-47", said: /^Новый владелец: Борис · [^·]+$/ },
  { password: "", said: /^Новый владелец: Борис · .+ · Подпишите передачу в своём amemo\.$/ },
])("the change is signed for the id on the screen, with the password «$password»", async (one) => {
  const user = userEvent.setup();
  const signed: unknown[] = [];
  const plain: unknown[] = [];
  const to = SAMPLE_IDS.file;
  Object.assign(team.members[1] ?? {}, { role: "admin" });
  server.use(
    http.get("/api/v1/identity", () =>
      HttpResponse.json({
        uid: ME,
        name: "Анна",
        agent: "person:anna",
        id: SAMPLE_IDS.made,
        key: { state: "locked", saved: null },
      }),
    ),
    http.get(`/api/v1/crystals/${TEAM}/about`, () => HttpResponse.json(page(ME, "Анна"))),
    http.get(`/api/v1/crystals/${TEAM}/about/owner`, ({ request }) =>
      HttpResponse.json({ to: new URL(request.url).searchParams.get("uid") === BORIS ? to : null }),
    ),
    http.post(`/api/v1/crystals/${TEAM}/about/owner`, async ({ request }) => {
      signed.push(await request.json());
      return HttpResponse.json(page(BORIS, "Борис"));
    }),
    http.put(`/api/v1/crystals/${TEAM}/about/owner`, async ({ request }) => {
      plain.push(await request.json());
      const handover = { uid: ME, name: "Анна", able: true, mine: true, to };
      return HttpResponse.json({ ...page(BORIS, "Борис"), handover });
    }),
  );
  connectTeam({ role: "admin" });
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  await memberAction(user, members, about.about.make_owner);
  const dialog = await screen.findByRole("alertdialog", { name: "Сделать владельцем: Борис?" });
  expect(within(dialog).getByText("Номер:").closest("p")).toHaveTextContent(shownId(to));
  expect([signed, plain]).toEqual([[], []]);
  const field = await within(dialog).findByLabelText("Пароль");
  if (one.password) {
    await user.type(field, one.password);
    await user.click(within(dialog).getByRole("button", { name: dialogs.team.cancel }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Набранное пропадёт.");
    const back = within(dialog).getByRole("button", { name: "Назад" });
    expect(back).toHaveFocus();
    await user.click(back);
    expect(field).toHaveValue(one.password);
  }
  await user.click(within(dialog).getByRole("button", { name: about.about.appoint }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  expect(signed).toEqual(
    one.password ? [{ uid: BORIS, to, window: expect.any(String), opener: { password: one.password } }] : [],
  );
  expect(plain).toEqual(one.password ? [] : [{ uid: BORIS }]);
  expect(within(members).getByRole("status").textContent).toMatch(one.said);
});

test("an id only the server vouches for is named as new, and the change goes unsigned", async () => {
  const user = userEvent.setup();
  const plain: unknown[] = [];
  const fresh = SAMPLE_IDS.file;
  Object.assign(team.members[1] ?? {}, { role: "admin" });
  server.use(
    http.get("/api/v1/identity", () =>
      HttpResponse.json({
        uid: ME,
        name: "Анна",
        agent: "person:anna",
        id: SAMPLE_IDS.made,
        key: { state: "locked", saved: null },
      }),
    ),
    http.get(`/api/v1/crystals/${TEAM}/about`, () => HttpResponse.json(page(ME, "Анна"))),
    http.get(`/api/v1/crystals/${TEAM}/about/owner`, () => HttpResponse.json({ to: null, new: fresh })),
    http.put(`/api/v1/crystals/${TEAM}/about/owner`, async ({ request }) => {
      plain.push(await request.json());
      const handover = { uid: ME, name: "Анна", able: true, mine: true, to: null };
      return HttpResponse.json({ ...page(BORIS, "Борис"), handover });
    }),
  );
  connectTeam({ role: "admin" });
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  await memberAction(user, members, about.about.make_owner);
  const dialog = await screen.findByRole("alertdialog", { name: "Сделать владельцем: Борис?" });
  expect(within(dialog).getByText("Новый номер:").closest("p")).toHaveTextContent(shownId(fresh));
  expect(within(dialog).getByText(about.about.unsigned_id)).toBeInTheDocument();
  expect(dialog).toHaveAccessibleDescription(`${about.about.owner_loss} ${about.about.unsigned_id}`);
  expect(within(dialog).queryByLabelText("Пароль")).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: about.about.appoint }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  expect(plain).toEqual([{ uid: BORIS }]); // a signature would go by POST, which nothing answers here
  expect(within(members).getByRole("status")).toHaveTextContent(about.about.handover_not_here);
});

test("no «Назначить владельцем» when the server keeps no page (built from the copy)", async () => {
  Object.assign(team.members[1] ?? {}, { role: "admin" });
  server.use(
    http.get(`/api/v1/crystals/${TEAM}/about`, () =>
      HttpResponse.json({
        crystal: { id: TEAM, name: "М" },
        about: null,
        topics: [],
        records: 0,
        owner: null,
        hash: null,
      }),
    ),
  );
  connectTeam({ role: "admin" });
  await admin();
  await userEvent.click(await screen.findByRole("button", { name: "Действия: Борис" }));
  await screen.findByRole("menuitem", { name: W.remove });
  expect(screen.queryByRole("menuitem", { name: about.about.make_owner })).not.toBeInTheDocument();
});

test("a restored server: «Копия от …: проверьте участников.» and «Впустить» lets the members in by key", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  let held: { at: string; copied_at: string } | null = {
    at: "2026-12-26T09:00:00Z",
    copied_at: "2026-12-20T10:00:00Z",
  };
  let admitted = 0;
  server.use(
    http.get(`/api/v1/crystals/${TEAM}/team/settings`, () => HttpResponse.json({ pass_on: false, held })),
    http.post(`/api/v1/crystals/${TEAM}/team/admit`, () => {
      admitted += 1;
      held = null;
      return HttpResponse.json({ held: null });
    }),
  );
  await admin();
  expect(await screen.findByText(W.copy_of.replace("{{date}}", "20 декабря 2026 г."))).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: W.let_in }));
  await waitFor(() => expect(admitted).toBe(1));
  await waitFor(() => expect(screen.queryByRole("button", { name: W.let_in })).not.toBeInTheDocument());
});
