// «Новое» (спецификация 2026-12-14-amemo-team-screens-design, раздел 1): строка каждого события, отметка
// «прочитано», «Нет связи», пусто.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { vi } from "vitest";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { rightsMock } from "../../mocks/rights";
import { teamWorkMock } from "../../mocks/teamWork";
import { renderWithApp } from "../../test/render";
import { NewsPage } from "./NewsPage";

const today = new Date().toISOString();
const by = { uid: "0193b7c2-0000-7000-8000-00000000b001", name: "Борис Ким", agent: "person:boris" };
const EVENTS = [
  { event: "created", kind: "decision", ref: "atm:d1", label: "Фасад крепим на анкеры М12", by, at: today },
  {
    event: "created",
    kind: "deviation",
    ref: "atm:x1",
    label: "Анкер М10 заменили на М12",
    by,
    at: today,
    related: { ref: "atm:o1", label: "Анкер М10" },
  },
  { event: "created", kind: "question", ref: "atm:q1", label: "Чем крепить кронштейн?", by, at: today },
  {
    event: "question_closed",
    kind: "question",
    ref: "atm:q2",
    label: "Какой шаг анкеров?",
    by,
    at: today,
    related: { ref: "atm:d2", label: "Шаг — 600 мм" },
  },
  { event: "divergence", kind: "decision", ref: "atm:v1", label: "Утеплитель 150 мм", by, at: today },
] as const;

test("строка каждого события: вид, название, вторая строка, кто; у расхождения — «Разобрать»", async () => {
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: EVENTS.map((e) => ({ ...e })) });
  await renderWithApp(<NewsPage />, "/");
  const day = await screen.findByRole("region", { name: "Сегодня" });
  const rows = within(day).getAllByRole("listitem");
  expect(rows).toHaveLength(5);
  expect(within(day).getByRole("link", { name: /Решение · Фасад крепим на анкеры М12/ })).toBeInTheDocument();
  expect(
    within(day).getByRole("link", { name: /Отклонение · Анкер М10 заменили на М12/ }),
  ).toBeInTheDocument();
  expect(within(day).getByText("Заменяет:")).toBeInTheDocument();
  expect(within(day).getByRole("link", { name: "Анкер М10" })).toBeInTheDocument();
  expect(within(day).getByRole("link", { name: /Вопрос · Чем крепить кронштейн/ })).toBeInTheDocument();
  expect(within(day).getByRole("link", { name: /Вопрос закрыт · Какой шаг анкеров/ })).toBeInTheDocument();
  expect(within(day).getByRole("link", { name: "Шаг — 600 мм" })).toBeInTheDocument();
  expect(within(day).getByRole("link", { name: /Расхождение · Утеплитель 150 мм/ })).toBeInTheDocument();
  expect(within(day).getByRole("button", { name: "Разобрать" })).toBeInTheDocument();
  expect(within(day).getAllByText("Борис Ким")).toHaveLength(5);
});

test("«Отметить всё прочитанным» шлёт cursor ответа и список пустеет", async () => {
  const user = userEvent.setup();
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: [{ ...EVENTS[0] }] });
  await renderWithApp(<NewsPage />, "/");
  await screen.findByRole("region", { name: "Сегодня" });
  await user.click(screen.getByRole("button", { name: "Отметить всё прочитанным" }));
  await waitFor(() => expect(teamWorkMock.state.reads).toEqual([{ crystal: MAIN_CRYSTAL, up_to: "42" }]));
  expect(await screen.findByText("Нового нет.")).toBeInTheDocument();
});

test("без связи — последнее полученное и строка «Нет связи»; отметка не двигается", async () => {
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: [{ ...EVENTS[0] }], offline: true });
  await renderWithApp(<NewsPage />, "/");
  expect(await screen.findByText("Нет связи. Список может быть неполным.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Фасад крепим/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Отметить всё прочитанным" })).toBeDisabled();
});

test("пусто: одно «Нового нет.», без даты последней отметки", async () => {
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: [], mark: "2026-12-14T10:00:00+00:00" });
  await renderWithApp(<NewsPage />, "/");
  expect(await screen.findByText("Нового нет.")).toBeInTheDocument();
  expect(screen.queryByText(/Последняя отметка:/)).toBeNull();
});

test("агенты теперь только читают облачные кристаллы: сказано один раз, «Вернуть» возвращает", async () => {
  const user = userEvent.setup();
  const told = "Агенты теперь только читают облачные кристаллы.";
  rightsMock.state.due = true;
  const first = await renderWithApp(<NewsPage />, "/");
  expect(await screen.findByText(told)).toBeInTheDocument();
  expect(screen.queryByText("Нового нет.")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  expect(await screen.findByText("Как было")).toBeInTheDocument();
  expect(screen.queryByText(told)).toBeNull();
  first.unmount();

  rightsMock.state.due = true;
  await renderWithApp(<NewsPage />, "/");
  await user.click(await screen.findByRole("button", { name: "Хорошо" }));
  expect(await screen.findByText("Нового нет.")).toBeInTheDocument();
  expect(screen.queryByText(told)).toBeNull();
  expect(rightsMock.state.answers).toEqual(["undo", "ok"]);
});

test("«Всё» добавляет заметки", async () => {
  const note = {
    event: "created",
    kind: "note",
    ref: "atm:n1",
    label: "Замер у окна",
    by,
    at: today,
  } as const;
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: [{ ...note }] });
  const { unmount } = await renderWithApp(<NewsPage />, "/");
  expect(await screen.findByText("Нового нет.")).toBeInTheDocument();
  unmount();
  await renderWithApp(<NewsPage all />, "/");
  expect(await screen.findByRole("link", { name: /Замер у окна/ })).toBeInTheDocument();
});

test("отметка — только когда показано всё: за пределом списка сперва «Показать ещё»", async () => {
  const user = userEvent.setup();
  const many = Array.from({ length: 60 }, (_, i) => ({
    ...EVENTS[0],
    ref: `atm:d${i}`,
    label: `Решение ${i}`,
    at: new Date(Date.now() - i * 1000).toISOString(),
  }));
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: many });
  await renderWithApp(<NewsPage />, "/");
  await screen.findByRole("link", { name: /Решение 0$/ });
  expect(screen.queryByRole("link", { name: /Решение 59$/ })).not.toBeInTheDocument();
  // долистывание здесь ничего не отмечает: показано не всё; «Показать ещё» догружает
  await user.click(screen.getByRole("button", { name: "Показать ещё" }));
  expect(await screen.findByRole("link", { name: /Решение 59$/ })).toBeInTheDocument();
  expect(teamWorkMock.state.reads).toEqual([]);
});

test("«Важное» не отмечает заметки, которых не показало", async () => {
  const note = {
    event: "created",
    kind: "note",
    ref: "atm:n1",
    label: "Замер у окна",
    by,
    at: today,
  } as const;
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: [{ ...EVENTS[0] }, { ...note }] });
  await renderWithApp(<NewsPage />, "/");
  await screen.findByRole("link", { name: /Фасад крепим/ });
  expect(screen.getByText(/Заметки и прочее — во «Всё»/)).toBeInTheDocument();
  expect(teamWorkMock.state.reads).toEqual([]);
});

test("«Отметить всё прочитанным» работает и за пределом 500: сперва называет, сколько не показано", async () => {
  const user = userEvent.setup();
  const many = Array.from({ length: 600 }, (_, i) => ({
    event: "created" as const,
    kind: "note",
    ref: `atm:n${i}`,
    label: `Заметка ${i}`,
    by,
    at: new Date(Date.now() - i * 1000).toISOString(),
  }));
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: [{ ...EVENTS[0] }, ...many] });
  await renderWithApp(<NewsPage />, "/");
  await screen.findByRole("link", { name: /Фасад крепим/ });
  await user.click(screen.getByRole("button", { name: "Отметить всё прочитанным" }));
  const ask = await screen.findByRole("alertdialog");
  expect(ask).toHaveTextContent("600 событий вы не видели");
  expect(teamWorkMock.state.reads).toEqual([]);
  await user.click(within(ask).getByRole("button", { name: "Отметить" }));
  await waitFor(() => expect(teamWorkMock.state.reads).toEqual([{ crystal: MAIN_CRYSTAL, up_to: "42" }]));
});

test("без связи «Всё» недоступно: показано только важное, и это сказано", async () => {
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: [{ ...EVENTS[0] }], offline: true });
  const { unmount } = await renderWithApp(<NewsPage all />, "/");
  expect(await screen.findByText("Без связи «Всё» недоступно, только важное.")).toBeInTheDocument();
  unmount();
  await renderWithApp(<NewsPage />, "/");
  await screen.findByText("Нет связи. Список может быть неполным.");
  expect(screen.getByText("Всё").closest("button")).toBeDisabled();
});

test("кристалл, чьё «Новое» не загрузилось, назван над списком остальных", async () => {
  const TEAM = "0193b7c2-0000-7000-8000-0000000000d1";
  db.crystals.push({ id: TEAM, name: "Объект А", main: false, created_at: "2026-12-14T09:00:00Z" });
  server.use(
    http.get(`/api/v1/crystals/${TEAM}/news`, () =>
      problem(409, "Нет связи с сервером команды", "no connection"),
    ),
  );
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: [{ ...EVENTS[0] }] });
  await renderWithApp(<NewsPage />, "/");
  await screen.findByRole("link", { name: /Фасад крепим/ });
  expect(await screen.findByText(/«Новое» в «Объект А» не загрузилось/)).toBeInTheDocument();
});

test("долистал до конца — отметка «прочитано» сдвигается сама, до cursor ответа", async () => {
  // jsdom has no IntersectionObserver: a stand-in that lets the test say when the end of the list comes into view
  const watchers: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        watchers.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  try {
    teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: [{ ...EVENTS[0] }, { ...EVENTS[2] }] });
    await renderWithApp(<NewsPage />, "/");
    await screen.findByRole("link", { name: /Фасад крепим/ });
    await waitFor(() => expect(watchers.length).toBeGreaterThan(0));
    const seeEnd = (isIntersecting: boolean) => {
      for (const w of watchers) w([{ isIntersecting }]);
    };
    seeEnd(false);
    await new Promise((r) => setTimeout(r, 1000));
    expect(teamWorkMock.state.reads).toEqual([]);
    seeEnd(true);
    await waitFor(() => expect(teamWorkMock.state.reads).toEqual([{ crystal: MAIN_CRYSTAL, up_to: "42" }]), {
      timeout: 3000,
    });
    // the list stays until the next opening
    expect(screen.getByRole("link", { name: /Фасад крепим/ })).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("запись модели подписана именем человека и знаком «агент», без имени программы", async () => {
  const ai = { ...by, agent: "model:claude-code" };
  teamWorkMock.state.news.set(MAIN_CRYSTAL, { events: [{ ...EVENTS[0], by: ai }] });
  await renderWithApp(<NewsPage />, "/");
  const day = await screen.findByRole("region", { name: "Сегодня" });
  expect(within(day).getByText("Борис Ким")).toBeInTheDocument();
  expect(within(day).getByText("агент")).toBeInTheDocument();
  expect(within(day).queryByText(/Claude Code/)).toBeNull();
});
