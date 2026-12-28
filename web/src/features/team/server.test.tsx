// The app opened on the team server itself: what the role table refuses (Session.off) is absent, and «Команда» is a
// section of Settings.
import { screen, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { Sidebar } from "../../app/shell/Sidebar";
import ru from "../../i18n/ru.json";
import { MAIN_CRYSTAL } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { SettingsView } from "../settings/SettingsView";

const MEMBER_OFF = [
  "backups",
  "catalyst",
  "crystals_edit",
  "crystals_move",
  "drafts",
  "enrichment",
  "folders_edit",
  "kind_override",
  "kinds_edit",
  "link_review",
  "link_withdraw",
  "maintenance",
  "migrations",
  "molecules",
  "publish",
  "remotes",
  "speech",
  "split",
  "sync",
  "team_admin",
  "team_log",
  "updates",
];

function onTeamServer(role: string, off: string[]) {
  server.use(
    http.get("/api/v1/session", () =>
      HttpResponse.json({
        ...session,
        owner: false,
        local: false,
        role,
        off,
        can_write: role !== "reader",
        person: { uid: "0193b7c2-0000-7000-8000-00000000a001", name: "Анна" },
      }),
    ),
  );
}

afterEach(() => localStorage.clear());

test("the left column leaves out Catalyst on a team server, and writing for a reader", async () => {
  onTeamServer("reader", [...MEMBER_OFF, "write", "review", "upload", "folders_move"]);
  await renderWithApp(<Sidebar chatOpen={false} onChat={() => {}} />);
  const column = within(screen.getByRole("navigation", { name: "Разделы" }));
  expect(await column.findByRole("link", { name: "Карта памяти" })).toBeInTheDocument();
  await vi.waitFor(() =>
    expect(column.queryByRole("button", { name: ru.chat.title })).not.toBeInTheDocument(),
  );
  expect(column.queryByRole("link", { name: "Запись" })).not.toBeInTheDocument();
});

test("Settings on a team server: no dictation, no Catalyst, no updates for a member; «Команда» is there", async () => {
  onTeamServer("member", MEMBER_OFF);
  await renderWithApp(<SettingsView initial="general" />);
  const nav = within(screen.getByRole("navigation", { name: "Разделы настроек" }));
  expect(await nav.findByRole("button", { name: "Команда" })).toBeInTheDocument();
  expect(nav.queryByRole("button", { name: ru.keeper.title })).not.toBeInTheDocument();
  const page = within(screen.getByRole("region", { name: "Общие" }));
  expect(await page.findByText(session.amem_version)).toBeInTheDocument();
  await vi.waitFor(() =>
    expect(page.queryByRole("button", { name: ru.speech.title })).not.toBeInTheDocument(),
  );
  expect(page.queryByRole("switch", { name: "Обновлять автоматически" })).not.toBeInTheDocument();
});

test("an administrator on the server can export the whole crystal without setting agent rights", async () => {
  onTeamServer("admin", ["remotes"]);
  await renderWithApp(<SettingsView initial={`storage/c-${MAIN_CRYSTAL}`} />);
  expect(await screen.findByText("Выгрузить кристалл")).toBeVisible();
});

test("Кристаллы on a team server: no connect, no create or migration for a member", async () => {
  onTeamServer("member", MEMBER_OFF);
  await renderWithApp(<SettingsView initial="storage" />);
  expect(await screen.findByRole("list", { name: "Кристаллы" })).toBeInTheDocument();
  await vi.waitFor(() =>
    expect(screen.queryByRole("button", { name: "Добавить" })).not.toBeInTheDocument(),
  );
  expect(screen.queryByRole("button", { name: "Новый кристалл" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Перенести заметки" })).not.toBeInTheDocument();
});
