import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { ChangesPage } from "./ChangesPage";

test("лента по дням: сегодня сверху; каждая строка называет, кто и что сделал", async () => {
  await renderWithApp(<ChangesPage who="all" since="ever" />, "/changes");
  const today = await screen.findByRole("region", { name: "Сегодня" });
  // свои действия — «Вы …» (сессия в образцах — anna)
  expect(within(today).getByText("Вы записали версию 2")).toBeInTheDocument();
  expect(within(today).getByText("Вы добавили связь «см. также»")).toBeInTheDocument();
  expect(within(today).getByText("Вы приняли правку")).toBeInTheDocument();
  const yesterday = screen.getByRole("region", { name: "Вчера" });
  // an agent's name carries the «агент» bubble; the words read out name the agent
  const spoken = [...yesterday.querySelectorAll(".ev__what")].map((el) => {
    const c = el.cloneNode(true) as HTMLElement;
    for (const n of c.querySelectorAll('[aria-hidden="true"]')) n.remove();
    return c.textContent;
  });
  expect(spoken.some((s) => s?.startsWith("Новая запись: "))).toBe(true);
  expect(spoken).toContain("Статус «Ждёт проверки»: Checker, агент");
  expect(spoken).toContain("Связь снята: Linker, агент");
  expect(within(yesterday).getAllByText("агент").length).toBeGreaterThan(0);
});

test("фильтр «Агенты» — только модели", async () => {
  await renderWithApp(<ChangesPage who="model" since="ever" />, "/changes");
  await screen.findByRole("region", { name: "Вчера" });
  expect(screen.queryByText("anna")).not.toBeInTheDocument();
  expect(screen.getAllByText("агент").length).toBeGreaterThan(0);
});

test("пакет модели отменяется целиком: вопрос, затем отмена и итог", async () => {
  const user = userEvent.setup();
  await renderWithApp(<ChangesPage who="all" since="ever" />, "/changes");
  const yesterday = await screen.findByRole("region", { name: "Вчера" });
  // кнопка — одна, у пакета модели; у своих правок её нет; появляется, когда сессия загрузилась
  await user.click(await within(yesterday).findByRole("button", { name: "Отменить пакет" }));
  expect(screen.queryAllByRole("button", { name: "Отменить пакет" })).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Да, отменить" }));
  expect(
    await screen.findByText("Отменено: выведено 1, возвращено 0, отклонено 0, без изменений 0"),
  ).toBeInTheDocument();
});

const merged = (extra: object) => ({
  at: new Date().toISOString(),
  agent: "model:amemo-catalyst",
  changeset: "0193b7c2-5e1a-7d40-9f2e-0000000000d1",
  merge: true,
  ...extra,
});

const mergeFeed = () =>
  server.use(
    http.get("/api/v1/changes", () =>
      HttpResponse.json({
        ref: null,
        since: null,
        until: null,
        events: [
          merged({ type: "link_created", id: "m-1", rel: "used_in", agent: "model:cowork", label: "Мост" }),
          merged({ type: "link_created", id: "m-2", rel: "merged_into", label: "Иванов П." }),
          merged({ type: "revision", id: "m-3", revision: 2, label: "Иванов Пётр" }),
        ],
      }),
    ),
  );

test("объединение Каталиста названо в ленте и отменяется целиком одной кнопкой", async () => {
  const user = userEvent.setup();
  mergeFeed();
  await renderWithApp(<ChangesPage who="all" since="ever" />, "/changes");
  const undo = await screen.findByRole("button", { name: "Отменить объединение" });
  expect(undo.closest(".ev__what")).toHaveTextContent("Объединены записи: Каталист");
  expect(screen.queryByRole("button", { name: "Отменить пакет" })).not.toBeInTheDocument();
  await user.click(undo);
  expect(screen.getByText("Вернуть обе записи?", { exact: false })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Да, отменить" }));
  expect(await screen.findByText("Объединение отменено")).toBeInTheDocument();
});

test("объединение, которое уже не отменить, называет причину", async () => {
  const user = userEvent.setup();
  mergeFeed();
  server.use(
    http.post("/api/v1/changesets/:id/revert", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "Conflict",
          status: 409,
          code: "merge_not_undoable",
          why: "edited_later",
          detail: "cannot undo: the remaining record was edited since",
        },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<ChangesPage who="all" since="ever" />, "/changes");
  await user.click(await screen.findByRole("button", { name: "Отменить объединение" }));
  await user.click(screen.getByRole("button", { name: "Да, отменить" }));
  expect(await screen.findByText("Нельзя отменить: запись уже правили")).toBeInTheDocument();
});
