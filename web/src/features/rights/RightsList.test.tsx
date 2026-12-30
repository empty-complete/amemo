import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { db } from "../../mocks/db";
import { problem } from "../../mocks/documents";
import { chatHandlers } from "../../mocks/handlers-chat";
import { server } from "../../mocks/node";
import { rightsMock } from "../../mocks/rights";
import { sampleTalk } from "../../mocks/talk";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { refreshMemory } from "../keeper/profile";
import SettingsWindow from "../settings/SettingsWindow";
import { settingsWindow } from "../settings/store";
import TalkPanel from "../talk/TalkPanel";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import { RightsList } from "./RightsList";

const { state } = rightsMock;
const id = (n: number) => `0193b000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const CLOUD = { remote: { sync: true } };
/** A crystal beside the main one, «Основной». */
function crystal(n: number, name: string, more: Partial<(typeof db.crystals)[number]> = {}) {
  db.crystals.push({ id: id(n), name, main: false, created_at: "2026-01-10T09:00:00Z", ...more });
}
const list = async (who = "catalyst") => {
  await renderWithApp(
    <>
      <RightsList who={who} />
      <UndoToasts />
    </>,
  );
  await screen.findByRole("button", { name: /Свои$/ });
};

afterEach(() => {
  act(() => {
    settingsWindow.close();
    resetQueue();
  });
});

test("the list keeps grey rows until the rights arrive", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(http.get("*/api/v1/rights", () => held));
  await renderWithApp(<RightsList who="catalyst" />);
  expect(document.querySelector(".setitem__text--gray")).toBeInTheDocument();
  release();
  await screen.findByRole("button", { name: /Свои$/ });
  expect(document.querySelector(".setitem__text--gray")).toBeNull();
});

test("one crystal: one row and nothing apart", async () => {
  await list();
  expect(selectTrigger("Свои")).toHaveTextContent("Читать и писать");
  expect(screen.getByText("Основной")).toBeInTheDocument();
  expect(screen.queryByText("Облачные")).toBeNull();
  expect(screen.queryByText("Отдельный кристалл")).toBeNull();
});

test("a crystal is set apart, keeps its right when its group changes, and goes back with a way to return", async () => {
  const user = userEvent.setup();
  crystal(201, "Дневник");
  crystal(202, "Стройка", CLOUD);
  await list();
  expect(selectTrigger("Облачные")).toHaveTextContent("Читать");

  // the picked crystal stands with its menu open; closed without a choice it goes again
  const another = selectTrigger("Отдельный кристалл");
  expect(another).toHaveTextContent("Выбрать");
  await user.click(another);
  const diary = await screen.findByRole("option", { name: "Дневник" });
  expect(screen.queryByRole("option", { name: "Выбрать" })).toBeNull();
  await user.click(diary);
  expect(await screen.findByRole("option", { name: "Нет" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("button", { name: /Дневник$/ })).toBeNull());
  await waitFor(() => expect(selectTrigger("Отдельный кристалл")).toHaveFocus());
  expect(state.puts).toEqual([]);

  await choose(user, "Отдельный кристалл", "Дневник");
  await user.click(await screen.findByRole("option", { name: "Нет" }));
  await waitFor(() =>
    expect(state.puts).toEqual([{ version: 0, who: "catalyst", crystal: id(201), mode: "deny" }]),
  );
  await choose(user, "Свои", "Читать");
  await waitFor(() => expect(state.version).toBe(2));
  expect(selectTrigger("Дневник")).toHaveTextContent("Нет");

  await choose(user, "Дневник", "Читать");
  expect(await screen.findByText("Как все свои")).toBeInTheDocument();
  expect(screen.getByText("Основной, Дневник")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Дневник$/ })).toBeNull();
  // the next choice takes the way back away
  await choose(user, "Свои", "Читать и писать");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull());
});

test("the way back stands over the settings window and can be pressed there", async () => {
  const user = userEvent.setup();
  crystal(201, "Дневник");
  state.chosen.set(`catalyst ${id(201)}`, "deny");
  await renderWithApp(
    <>
      <SettingsWindow />
      <UndoToasts />
    </>,
  );
  act(() => settingsWindow.open("keeper/crystals"));
  const settings = await screen.findByRole("dialog", { name: "Настройки" });
  await within(settings).findByRole("button", { name: /Дневник$/ });
  await choose(user, "Дневник", "Читать и писать", settings);
  await user.click(await screen.findByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(selectTrigger("Дневник", settings)).toHaveTextContent("Нет"));
  expect(state.puts.map((p) => p.mode)).toEqual(["service", "deny"]);
});

test("a server that gives less stands apart, and the wider right cannot be chosen", async () => {
  const user = userEvent.setup();
  crystal(203, "Стройка", CLOUD);
  crystal(204, "Наука", CLOUD);
  crystal(205, "Архив", CLOUD);
  state.chosen.set("* cloud", "service");
  state.server.set(id(204), "read");
  state.server.set(id(205), "deny");
  await list("codex");
  expect(screen.getByRole("tooltip", { name: /Это просьба, не запрет/ })).toBeInTheDocument();
  expect(screen.getByRole("tooltip", { name: /Изменения сразу увидят/ })).toBeInTheDocument();
  expect(screen.getByText("Нет доступа на сервере")).toBeInTheDocument();
  expect(selectTrigger("Архив")).toBeDisabled();
  expect(screen.getByText("Сервер даёт только читать")).toBeInTheDocument();
  await user.click(selectTrigger("Наука"));
  expect(await screen.findByRole("option", { name: "Читать и писать" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("Catalyst reads cloud crystals until he is let write there; his own memory is named", async () => {
  const user = userEvent.setup();
  crystal(206, "Стройка", CLOUD);
  crystal(207, "Заметки", { purpose: "catalyst" });
  state.chosen.set(`catalyst ${id(207)}`, "read");
  await list();
  expect(screen.getByText("Здесь его память")).toBeInTheDocument();
  expect(selectTrigger("Облачные")).toHaveTextContent(/^Читать$/);
  expect(screen.queryByText("Изменения сразу увидят")).toBeNull();
  await choose(user, "Облачные", "Читать и писать");
  expect(await screen.findByText("Изменения сразу увидят")).toBeInTheDocument();
  expect(state.puts.at(-1)).toMatchObject({ who: "catalyst", sort: "cloud", mode: "service" });
});

test("the talk beside takes its new name when he may read less, and when he has forgotten something", async () => {
  const user = userEvent.setup();
  const talk = { ...sampleTalk(), unanswered: [], jobs: [] };
  server.use(...chatHandlers(talk));
  const { client } = await renderWithApp(
    <>
      <TalkPanel pressed={false} onClose={() => undefined} />
      <RightsList who="catalyst" />
    </>,
  );
  const named = (name: string) => screen.findByRole("button", { name: `Разговоры. Открыт: ${name}` });
  await named(talk.thread.title);
  await screen.findByRole("button", { name: /Свои$/ });
  // the answer that gave the name is hidden now: the service names the talk by its question
  talk.thread.title = "Сколько датчиков?";
  await choose(user, "Свои", "Нет");
  expect(await named("Сколько датчиков?")).toBeInTheDocument();
  talk.thread.title = "…";
  act(() => void refreshMemory(client));
  expect(await named("…")).toBeInTheDocument();
});

test("a refused save puts the value back and says why at its row; a change elsewhere is read quietly", async () => {
  const user = userEvent.setup();
  await list();
  server.use(http.put("/api/v1/rights", () => problem(500, "internal"), { once: true }));
  await choose(user, "Свои", "Нет");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(selectTrigger("Свои")).toHaveTextContent("Читать и писать");
  // another window has saved meanwhile
  state.chosen.set("catalyst own", "read");
  state.version = 7;
  await choose(user, "Свои", "Нет");
  await waitFor(() => expect(selectTrigger("Свои")).toHaveTextContent(/^Читать$/));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("forty crystals: still the group, the exceptions and a search over them", async () => {
  const user = userEvent.setup();
  for (let n = 1; n <= 40; n++) {
    crystal(300 + n, `Кристалл ${n}`);
    if (n <= 9) state.chosen.set(`catalyst ${id(300 + n)}`, "deny");
  }
  await list();
  expect(screen.getByText("32 кристалла")).toBeInTheDocument();
  await user.type(screen.getByRole("searchbox", { name: "Найти кристалл" }), "7");
  expect(selectTrigger("Кристалл 7")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Кристалл 8$/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Очистить" }));
  expect(screen.getByRole("searchbox", { name: "Найти кристалл" })).toHaveFocus();
  expect(selectTrigger("Кристалл 8")).toBeInTheDocument();
  // the list of those left is long too: it has a search of its own
  await user.click(selectTrigger("Отдельный кристалл"));
  await user.keyboard("39");
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
  await user.click(screen.getByRole("option", { name: "Кристалл 39" }));
  expect(await screen.findByRole("option", { name: "Нет" })).toBeInTheDocument();
});
