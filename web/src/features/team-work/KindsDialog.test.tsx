// «Виды в этом кристалле» (спецификация 2026-12-14-amemo-team-screens-design, раздел 3): переключатели у
// администратора, список без них у участника, подтверждение при выключении вида с записями, отбор видов в поле записи.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import vocabKind from "../../mocks/fixtures/vocab-kind.json";
import { server } from "../../mocks/node";
import { teamWorkMock } from "../../mocks/teamWork";
import { renderWithApp } from "../../test/render";
import type { Crystal } from "../crystals/choice";
import { mayDeviate, useAllowedKinds, useKindsOf } from "./allowed";
import { mayEditKinds } from "./KindsButton";
import { KindsDialog } from "./KindsDialog";

const TEAM = "0193b7c2-0000-7000-8000-0000000000d1";
const crystal = (role: "admin" | "member" | null): Crystal =>
  ({
    id: TEAM,
    name: "Фасады",
    main: false,
    atoms: 3,
    created_at: "2026-12-14T09:00:00Z",
    remote: role ? { role } : null,
  }) as unknown as Crystal;

test("кто меняет: человек в своём кристалле и администратор командного", () => {
  expect(mayEditKinds(crystal(null), true)).toBe(true);
  expect(mayEditKinds(crystal("admin"), true)).toBe(true);
  expect(mayEditKinds(crystal("member"), true)).toBe(false);
  expect(mayEditKinds(crystal(null), false)).toBe(false);
});

test("администратор: переключатели; выключить вид с записями — после подтверждения", async () => {
  const user = userEvent.setup();
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["decision", "deviation", "question", "note"], team: true });
  teamWorkMock.state.counts = { decision: 2, note: 0 };
  await renderWithApp(<KindsDialog crystal={crystal("admin")} editable onClose={() => {}} />, "/");
  const list = await screen.findByRole("list", { name: "Виды в этом кристалле" });
  const decision = within(list).getByRole("switch", { name: /Решение: Разрешён в этом кристалле/ });
  expect(decision).toBeChecked();
  expect(within(list).getByText(/2 записи/)).toBeInTheDocument();
  // вид без записей выключается сразу
  await user.click(within(list).getByRole("switch", { name: /Вопрос: Разрешён/ }));
  await waitFor(() => expect(teamWorkMock.state.puts).toHaveLength(1));
  expect(teamWorkMock.state.puts[0]?.allowed).not.toContain("question");
  // вид с записями — подтверждение
  await user.click(decision);
  const ask = await screen.findByRole("alertdialog");
  expect(ask).toHaveTextContent("Записи вида останутся, новых не будет.");
  await user.click(within(ask).getByRole("button", { name: "Выключить" }));
  await waitFor(() => expect(teamWorkMock.state.puts).toHaveLength(2));
  expect(teamWorkMock.state.puts[1]?.allowed).not.toContain("decision");
});

test("a person, a place and a document stand in the same list, allowed without a switch", async () => {
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["decision", "deviation", "question", "note"], team: true });
  await renderWithApp(<KindsDialog crystal={crystal("admin")} editable onClose={() => {}} />, "/");
  const list = within(await screen.findByRole("list", { name: "Виды в этом кристалле" }));
  expect(list.getByRole("switch", { name: /^Решение: Разрешён/ })).toBeInTheDocument();
  for (const name of ["Человек", "Место", "Документ"]) {
    expect(list.getByText(name).closest("li")).toHaveTextContent(/Разрешён$/);
    expect(list.queryByRole("switch", { name: new RegExp(`^${name}:`) })).toBeNull();
  }
  expect(screen.queryByText("Люди, места и документы разрешены всегда.")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Подсказка" }));
  expect(await screen.findByText("Люди, места и документы разрешены всегда.")).toBeInTheDocument();
  // allowed ones first, as the kinds with a switch that is on
  const rows = list.getAllByRole("listitem").map((x) => x.dataset.kind ?? "");
  expect(rows.indexOf("person")).toBeLessThan(rows.indexOf("fact"));
});

test("the first list of a crystal names no kind of the family object: they need no leave", async () => {
  const user = userEvent.setup();
  teamWorkMock.state.counts = {};
  await renderWithApp(<KindsDialog crystal={crystal(null)} editable onClose={() => {}} />, "/");
  await user.click(await screen.findByRole("switch", { name: /^Урок: Разрешён/ }));
  await waitFor(() => expect(teamWorkMock.state.puts).toHaveLength(1));
  const others = vocabKind.filter((k) => k.family !== "object" && k.code !== "lesson").map((k) => k.code);
  // with the kind this person has made
  expect(teamWorkMock.state.puts[0]?.allowed.toSorted()).toEqual([...others, "sensor_reading"].toSorted());
});

test("участник: список без переключателей и фраза, кто меняет", async () => {
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["decision", "note"], team: true });
  await renderWithApp(<KindsDialog crystal={crystal("member")} editable={false} onClose={() => {}} />, "/");
  const list = await screen.findByRole("list", { name: "Виды в этом кристалле" });
  expect(within(list).queryAllByRole("switch")).toHaveLength(0);
  expect(screen.getByText("Виды меняет администратор.")).toBeInTheDocument();
  for (const name of ["Решение", "Заметка", "Человек"])
    expect(within(list).getByText(name).closest("li")).toHaveTextContent(/Разрешён$/);
  expect(within(list).getByText("Факт").closest("li")).toHaveTextContent(/Выключен$/);
});

function Allowed() {
  const kinds = useAllowedKinds();
  return <p>{kinds ? kinds.join(",") : "все"}</p>;
}

test("поле записи: только разрешённые виды кристалла; без списка — все", async () => {
  teamWorkMock.state.kinds.set(MAIN_CRYSTAL, { allowed: ["decision", "note"] });
  const { unmount } = await renderWithApp(<Allowed />, "/");
  // object kinds are always allowed: the field offers a person and a document as well
  expect(await screen.findByText(/^decision,note,.*person/)).toBeInTheDocument();
  expect(screen.getByText(/document/)).toBeInTheDocument();
  // поле записи не просит считать записи по видам
  expect(teamWorkMock.state.kindGets.length).toBeGreaterThan(0);
  expect(teamWorkMock.state.kindGets).not.toContain(true);
  unmount();
  teamWorkMock.state.kinds.clear();
  await renderWithApp(<Allowed />, "/");
  expect(await screen.findByText("все")).toBeInTheDocument();
});

test("«Все кристаллы»: виды «Входящих», куда ляжет новая запись, а не главного", async () => {
  const INBOX = "0193b7c2-0000-7000-8000-0000000000e9";
  db.crystals.push({
    id: INBOX,
    name: "Входящие",
    main: false,
    purpose: "inbox",
    created_at: "2026-12-14T09:00:00Z",
  });
  teamWorkMock.state.kinds.set(MAIN_CRYSTAL, { allowed: ["decision"] });
  teamWorkMock.state.kinds.set(INBOX, { allowed: ["note"] });
  try {
    await renderWithApp(<Allowed />, "/");
    expect(await screen.findByText(/^note,/)).toBeInTheDocument();
    expect(screen.queryByText(/decision/)).toBeNull();
  } finally {
    db.crystals.splice(
      db.crystals.findIndex((c) => c.id === INBOX),
      1,
    );
    teamWorkMock.state.kinds.clear();
  }
});

function KindsOfTeam() {
  const kinds = useKindsOf(TEAM);
  return <p>{kinds ? kinds.join(",") : "все"}</p>;
}

test("a cloud crystal's own object kind comes from that crystal's vocabulary", async () => {
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["decision", "note"], team: true });
  const asked: (string | null)[] = [];
  server.use(
    http.get("/api/v1/vocab/kind", ({ request }) => {
      const crystal = new URL(request.url).searchParams.get("crystal");
      asked.push(crystal);
      const own = crystal === TEAM ? [{ ...vocabKind.find((k) => k.code === "person"), code: "rig" }] : [];
      return HttpResponse.json([...vocabKind, ...own]);
    }),
  );
  await renderWithApp(<KindsOfTeam />, "/");
  expect(await screen.findByText(/^decision,note,.*rig/)).toBeInTheDocument();
  expect(asked).toContain(TEAM);
});

test("«Записать отклонение» — только когда в кристалл записи можно писать новое", () => {
  const base = { person: true, live: true, kind: "decision", create: null };
  expect(mayDeviate(base)).toBe(true);
  expect(mayDeviate({ ...base, create: "reader" })).toBe(false);
  expect(mayDeviate({ ...base, create: "revoked" })).toBe(false);
  expect(mayDeviate({ ...base, person: false })).toBe(false);
  expect(mayDeviate({ ...base, kind: "deviation" })).toBe(false);
  expect(mayDeviate({ ...base, live: false })).toBe(false);
});

test("выключение одного вида: список службы с её версией, вид, неизвестный устройству, остаётся", async () => {
  const user = userEvent.setup();
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["decision", "inspection", "note"], team: true });
  await renderWithApp(<KindsDialog crystal={crystal("admin")} editable onClose={() => {}} />, "/");
  const list = await screen.findByRole("list", { name: "Виды в этом кристалле" });
  await user.click(within(list).getByRole("switch", { name: /Решение: Разрешён/ }));
  await waitFor(() => expect(teamWorkMock.state.puts).toHaveLength(1));
  expect(teamWorkMock.state.puts[0]).toMatchObject({ allowed: ["inspection", "note"], changed_at: null });
});

test("выключить заметку: подтверждение называет зависимость отклонения", async () => {
  const user = userEvent.setup();
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["decision", "deviation", "note"], team: true });
  await renderWithApp(<KindsDialog crystal={crystal("admin")} editable onClose={() => {}} />, "/");
  const list = await screen.findByRole("list", { name: "Виды в этом кристалле" });
  await user.click(within(list).getByRole("switch", { name: /Заметка: Разрешён/ }));
  const ask = await screen.findByRole("alertdialog");
  expect(ask).toHaveTextContent("Без вида «Заметка» нельзя вписать «Было» текстом");
  expect(teamWorkMock.state.puts).toHaveLength(0);
});

test("«Записать отклонение» скрыто, когда отклонение не разрешено в кристалле записи", () => {
  const base = { person: true, live: true, kind: "decision", create: null };
  expect(mayDeviate({ ...base, allowed: ["decision", "note"] })).toBe(false);
  expect(mayDeviate({ ...base, allowed: ["decision", "deviation"] })).toBe(true);
});
