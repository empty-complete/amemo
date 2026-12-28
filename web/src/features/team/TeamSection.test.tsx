// «Токены» и «Кто приглашает» in «Команда» (spec «Доступ», «Команда»): a member sees only their own invitations, the
// box «Вошли за 7 дней» is there and goes when there are no such people, an older server says «Сервер старее.».
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import main from "../../i18n/ru.json";
import { SAMPLE_IDS } from "../../mocks/keys";
import { server } from "../../mocks/node";
import { connectTeam, ME, TEAM, team } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { chooseValue, selectTrigger } from "../../test/select";
import about from "../crystals/about/i18n/ru.json";
import { shownId } from "../settings/identity/api";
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
    if (member.uid === GLEB) member.uid = String(i);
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

test("a member at «Приглашают: все» sees their own invitations and the people they invited", async () => {
  team.passOn = true;
  gleb(day(1));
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
  const invited = await screen.findByRole("region", { name: W.my_invited });
  expect(within(invited).getByText("Глеб")).toBeInTheDocument();
  expect(within(invited).queryByText("Анна")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: W.members })).not.toBeInTheDocument();
  const invitations = screen.getByRole("region", { name: W.invitations });
  // a role not above one's own: a member gives reader or member, never administrator
  await userEvent.click(within(invitations).getByRole("button", { name: W.invite }));
  const dialog = await screen.findByRole("dialog", { name: W.invite });
  await userEvent.click(selectTrigger(W.invite_role, dialog));
  expect(await screen.findByRole("option", { name: "участник" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "администратор" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(within(dialog).getByRole("button", { name: dialogs.team.cancel }));
  expect(await within(invitations).findAllByRole("button", { name: W.cancel_invite })).toHaveLength(1);
  expect(screen.queryByText(W.members_admin_only)).not.toBeInTheDocument();
  expect(screen.queryByRole("switch", { name: W.who_invites })).not.toBeInTheDocument();
});

test("at «Приглашают: администраторы» a member sees what they saw before", async () => {
  connectTeam();
  await renderWithApp(<TeamSection place={{ kind: "remote", crystal: TEAM }} teamRole="member" me={BORIS} />);
  expect(await screen.findByText(W.members_admin_only)).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: W.invitations })).not.toBeInTheDocument();
  expect(await screen.findByRole("region", { name: W.my_devices })).toBeInTheDocument();
});

test("removal: the box «Вошли за 7 дней» is on and takes those people too", async () => {
  const user = userEvent.setup();
  gleb(day(1));
  connectTeam({ role: "admin" });
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  expect(await within(members).findByText(/приглашение: Борис/)).toBeInTheDocument();
  const remove = await within(members).findAllByRole("button", { name: W.remove });
  await user.click(remove[0] as HTMLElement);
  const dialog = await screen.findByRole("alertdialog", { name: "Исключить участника?" });
  const box = within(dialog).getByRole("checkbox", {
    name: "Исключить и вошедших по приглашению за 7 дней: 1",
  });
  expect(box).toBeChecked();
  // who goes too stands in the window, not in a hint
  expect(within(dialog).getByText("Глеб").closest('[role="tooltip"]')).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: W.remove }));
  await waitFor(() => expect(team.members.find((m) => m.uid === GLEB)?.removed_at).toBeTruthy());
});

test("removal: nobody joined within 7 days — no box", async () => {
  const user = userEvent.setup();
  gleb(day(30));
  connectTeam({ role: "admin" });
  await admin();
  const members = await screen.findByRole("region", { name: W.members });
  const remove = await within(members).findAllByRole("button", { name: W.remove });
  await user.click(remove[0] as HTMLElement);
  const dialog = await screen.findByRole("alertdialog", { name: "Исключить участника?" });
  expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: W.remove }));
  await waitFor(() => expect(team.members.find((m) => m.uid === BORIS)?.removed_at).toBeTruthy());
  expect(team.members.find((m) => m.uid === GLEB)?.removed_at).toBeFalsy();
});

test("an administrator sets «Приглашают» and sees recent log entries", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  await admin();
  await user.click(await screen.findByRole("switch", { name: W.who_invites }));
  await waitFor(() => expect(team.passOn).toBe(true));
  expect(await screen.findByRole("region", { name: W.log })).toBeInTheDocument();
});

test("«Токен для агента» is shown once with «Скопировать»", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  await admin();
  await user.click(await screen.findByRole("button", { name: new RegExp(W.ai_token) }));
  await user.click(await screen.findByRole("option", { name: "Claude" }));
  const token = await screen.findByText("amt_mock-token-for-ai");
  const shown = token.closest('[role="status"]') as HTMLElement;
  expect(shown).toHaveTextContent("Агент · Claude");
  expect(shown).toHaveTextContent("amt_mock-token-for-ai");
  expect(within(shown).getByRole("button", { name: W.copy })).toBeInTheDocument();
});

test("an older server: no new buttons, «Сервер старее.»", async () => {
  team.passOn = null;
  connectTeam({ role: "admin" });
  await admin();
  expect(await screen.findByText(dialogs.team.error.server_old)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: new RegExp(W.ai_token) })).not.toBeInTheDocument();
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
  const buttons = await within(members).findAllByRole("button", { name: about.about.make_owner });
  expect(buttons).toHaveLength(1);
  await user.click(buttons[0] as HTMLElement);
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
  await user.click(await within(members).findByRole("button", { name: about.about.make_owner }));
  const dialog = await screen.findByRole("alertdialog", { name: about.about.make_owner });
  expect(within(dialog).getByText(new RegExp(shownId(to)))).toBeInTheDocument();
  expect([signed, plain]).toEqual([[], []]);
  const field = await within(dialog).findByLabelText("Пароль");
  if (one.password) await user.type(field, one.password);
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
  await user.click(await within(members).findByRole("button", { name: about.about.make_owner }));
  const dialog = await screen.findByRole("alertdialog", { name: about.about.make_owner });
  expect(within(dialog).getByText(`Новый id: ${shownId(fresh)}`)).toBeInTheDocument();
  expect(within(dialog).getByText(about.about.unsigned_id)).toBeInTheDocument();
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
  await screen.findByRole("region", { name: W.members });
  expect(screen.queryByRole("button", { name: about.about.make_owner })).not.toBeInTheDocument();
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
