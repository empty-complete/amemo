// Не принимать виды: исключения, подтверждение и отбор в поле записи.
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
import { KindsRow } from "./KindsDialog";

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

async function exclude(user: ReturnType<typeof userEvent.setup>, name: string) {
  const box = await screen.findByRole("combobox", { name: "Не принимать виды" });
  await waitFor(() => expect(box).toBeEnabled());
  await user.clear(box);
  await user.type(box, name);
  await user.click(await screen.findByRole("option", { name }));
}

test("администратор: выключить вид с записями — после подтверждения", async () => {
  const user = userEvent.setup();
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["decision", "deviation", "question", "note"], team: true });
  teamWorkMock.state.counts = { decision: 2, note: 0 };
  await renderWithApp(<KindsRow crystal={crystal("admin")} editable />, "/");
  await exclude(user, "Вопрос");
  await waitFor(() => expect(teamWorkMock.state.puts).toHaveLength(1));
  expect(teamWorkMock.state.puts[0]?.allowed).not.toContain("question");
  // вид с записями — подтверждение
  await exclude(user, "Решение");
  const ask = await screen.findByRole("alertdialog");
  expect(ask).toHaveTextContent("Записи вида останутся, новых не будет.");
  expect(ask).toHaveAccessibleName("Не принимать «Решение»?");
  await user.click(within(ask).getByRole("button", { name: "Не принимать" }));
  await waitFor(() => expect(teamWorkMock.state.puts).toHaveLength(2));
  expect(teamWorkMock.state.puts[1]?.allowed).not.toContain("decision");
});

test.each(["admin", null] as const)("the hint names the allowed kinds for %s", async (role) => {
  await renderWithApp(<KindsRow crystal={crystal(role)} editable />, "/");
  const words = /^Всегда принимает: Документ, .*Проект, .*Человек$/;
  const mark = await screen.findByRole("button", { name: "Подсказка", description: words });
  expect(screen.getByText(words)).toHaveAttribute("role", "tooltip");
  expect(mark).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(mark);
  expect(mark).toHaveAttribute("aria-expanded", "true");
});

test("the first list of a crystal names no kind of the family object: they need no leave", async () => {
  const user = userEvent.setup();
  teamWorkMock.state.counts = {};
  await renderWithApp(<KindsRow crystal={crystal(null)} editable />, "/");
  await exclude(user, "Урок");
  await waitFor(() => expect(teamWorkMock.state.puts).toHaveLength(1));
  const others = vocabKind.filter((k) => k.family !== "object" && k.code !== "lesson").map((k) => k.code);
  // with the kind this person has made
  expect(teamWorkMock.state.puts[0]?.allowed.toSorted()).toEqual([...others, "sensor_reading"].toSorted());
});

test("участник видит исключения и не может менять их", async () => {
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["decision", "note"], team: true });
  await renderWithApp(<KindsRow crystal={crystal("member")} editable={false} />, "/");
  expect(await screen.findByText(/Факт/, { selector: ".setvalue" })).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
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
  await renderWithApp(<KindsRow crystal={crystal("admin")} editable />, "/");
  await exclude(user, "Решение");
  await waitFor(() => expect(teamWorkMock.state.puts).toHaveLength(1));
  expect(teamWorkMock.state.puts[0]).toMatchObject({ allowed: ["inspection", "note"], changed_at: null });
});

test("выключить заметку: подтверждение называет зависимость отклонения", async () => {
  const user = userEvent.setup();
  teamWorkMock.state.kinds.set(TEAM, { allowed: ["decision", "deviation", "note"], team: true });
  await renderWithApp(<KindsRow crystal={crystal("admin")} editable />, "/");
  await exclude(user, "Заметка");
  const ask = await screen.findByRole("alertdialog");
  expect(ask).toHaveTextContent("Без вида «Заметка» нельзя вписать «Было» текстом");
  expect(teamWorkMock.state.puts).toHaveLength(0);
});

test("«Записать отклонение» скрыто, когда отклонение не разрешено в кристалле записи", () => {
  const base = { person: true, live: true, kind: "decision", create: null };
  expect(mayDeviate({ ...base, allowed: ["decision", "note"] })).toBe(false);
  expect(mayDeviate({ ...base, allowed: ["decision", "deviation"] })).toBe(true);
});
