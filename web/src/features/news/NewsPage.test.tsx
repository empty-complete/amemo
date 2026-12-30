import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import { autobackupMock } from "../../mocks/autobackup";
import { problem } from "../../mocks/documents";
import { chatHandlers } from "../../mocks/handlers-chat";
import { keyMock } from "../../mocks/keys";
import { id, samples } from "../../mocks/needSamples";
import { NEED_KINDS, needsMock } from "../../mocks/needs";
import { server } from "../../mocks/node";
import { rightsMock } from "../../mocks/rights";
import { sampleTalk } from "../../mocks/talk";
import { renderWithApp } from "../../test/render";
import { settingsWindow } from "../settings/store";
import { Done } from "./Done";
import { HOLD, useGuard } from "./guard";
import { changeText, choice, describeNeed, type Need, shortId, together, values } from "./kinds";
import { NewsPage } from "./NewsPage";
import { openItems, reconcile, Visit } from "./state";
import { Values } from "./Values";

const leads = ["ask", "new_id", "file", "backup", "refuted", "two_values", "edit", "deviation", "rule"];

test.each(NEED_KINDS)("%s has a question and only the intended links", (kind) => {
  needsMock.show(kind);
  const row = needsMock.rows[0] as Need;
  const view = describeNeed(row, i18n.t, "ru");
  expect(view.question).toBeTruthy();
  expect(view.question).not.toContain("news.");
  expect(view.link).toBe(leads.includes(kind));
  expect(view.buttons.length).toBeGreaterThan(0);
  if (kind === "rule") expect(choice(row, "left")).toBe("right");
  if (kind === "tidy") expect(view.question).toBe("12 записей сплошным текстом");
  if (kind === "refused") expect(view.facts[0]?.text).toBe("У вида «Смета» нет поля «Подрядчик»");
});

test.each([
  ["Нет", "revoke", "Компьютер отключён"],
  ["Впустить", "mine", "Компьютер ваш"],
])("a computer shows its comparison code before %s", async (label, action, result) => {
  needsMock.show("mine");
  const row = needsMock.rows[0] as Need;
  const id = "A".repeat(43);
  row.values = { id, computer: "Ноутбук" };
  const user = userEvent.setup();
  await renderWithApp(<NewsPage />);
  const button = await screen.findByRole("button", { name: `${label}, Впустить «Ноутбук»?` });
  expect(screen.getByText("2222-2222-2222-2222-2222")).toBeVisible();
  expect(keyMock.sent).toEqual([]);
  await user.click(button);
  expect(await screen.findByText(result)).toBeVisible();
  expect(keyMock.sent.map((s) => s.path)).toEqual([`${action}/${id}`]);
});

test("questions name the number to compare and the decision being replaced", () => {
  const known = describeNeed(samples("known")[0] as Need, i18n.t, "ru");
  expect(known.buttons[0]?.label).toBe("Сравнить номер");
  expect(known.facts[1]?.text).toMatch(/^номер /);
  const other = describeNeed(samples("deviation")[0] as Need, i18n.t, "ru");
  expect(other.question).toBe("Тимур Ким предлагает другое вместо «Стальные опоры»");
});

test("a title change starts with a capital letter", () => {
  const row = samples("edit")[0] as Need;
  const edit = { ...row, values: { fields: ["label"], value: null } };
  expect(changeText(edit, i18n.t, "ru")).toBe("Название");
  edit.values.fields.unshift("body");
  expect(changeText(edit, i18n.t, "ru")).toBe("Текст, название");
});

test("measurements in questions stay together, including signs and thousands", () => {
  expect(together("При 5 °C: 1 860 мм ±2 %")).toBe("При 5\u00a0°C: 1\u00a0860\u00a0мм ±2\u00a0%");
});

test("the number at the end of a record name stays with its word", () => {
  expect(together("«Опора 4» и «Опора № 4»")).toBe("«Опора\u00a04» и «Опора\u00a0№\u00a04»");
  expect(together("“Tower 14”")).toBe("“Tower\u00a014”");
});

test("the two short groups match the id in settings", () => {
  expect(shortId("A".repeat(43))).toBe("2222 2222");
});

test("the file summary counts only the requests still waiting for an answer", () => {
  const group = samples("crowded").find((row) => row.kind === "file") as Need;
  const remaining = (n: number) => {
    const row = { ...group, items: group.items.slice(-n), n };
    return describeNeed(row, i18n.t, "ru").facts[0];
  };
  expect(remaining(4)?.rest).toBe("и ещё 1");
  expect(remaining(4)?.files?.phoneRest).toBe("и ещё 3");
  expect(remaining(2)?.rest).toBe("");
  expect(remaining(2)?.files?.phoneRest).toBe("и ещё 1");
  expect(remaining(1)?.files?.phoneRest).toBe("");
  expect(remaining(1)?.files?.names[0]?.name).toBe("Схема трассы.dwg");
});

test("a document without a certain value quotes the claim and never invents a second number", () => {
  needsMock.show("refuted");
  const row = needsMock.rows[0] as Need;
  const claim = "Начало смены в семь";
  const view = describeNeed({ ...row, values: { ...row.values, says: null, claim } }, i18n.t, "ru");
  expect(view.question).toContain(claim);
  expect(view.buttons.map((b) => b.label)).toEqual(["Оставить", "Убрать запись"]);
  expect(view.facts[0]?.place).toEqual(row.place);
});

test("a web citation and its open document use the address when there is no title", async () => {
  needsMock.show("refuted");
  const row = needsMock.rows[0] as Need;
  const url = "https://example.org/tower";
  row.place = { object: "obj:tower", title: null, version: 1, page: null, quote: null };
  server.use(
    http.get("/api/v1/objects/tower", () =>
      HttpResponse.json({ id: "obj:tower", kind: "web", url, versions: [] }),
    ),
    http.get("/api/v1/objects/tower/versions/1/text", () => HttpResponse.json({ pages: [] })),
  );
  const user = userEvent.setup();
  await renderWithApp(<NewsPage />);
  const cite = await screen.findByRole("button", { name: url });
  expect(cite).toHaveAttribute("data-whole", url);
  await user.click(cite);
  const panel = await screen.findByRole("complementary", { name: url });
  expect(within(panel).getByText(url)).toBeVisible();
});

test.each([1, 2])("the first page is named only for a multi-page source (%i pages)", async (pages) => {
  needsMock.show("refuted");
  const row = needsMock.rows[0] as Need;
  row.place = { object: "obj:manual", title: null, version: 1, page: 1, quote: null };
  server.use(
    http.get("/api/v1/objects/manual", () =>
      HttpResponse.json({ id: "manual", kind: "file", original_name: "Схема.pdf", pages, versions: [] }),
    ),
  );
  await renderWithApp(<NewsPage />);
  // The name and the page count come from the same response.
  const name = pages === 1 ? "Схема.pdf" : "Схема.pdf стр. 1";
  expect(await screen.findByRole("button", { name })).toBeVisible();
});

test("questions answered together can be undone separately, an earlier choice stands", () => {
  needsMock.show("import");
  const visit = new Visit();
  visit.rows = needsMock.rows;
  const row = visit.rows[0] as Need;
  const one = row.items[0] as Need;
  const two = row.items[1] as Need;
  visit.answer(one, { action: "left", undo: "earlier" });
  for (const item of openItems(row, visit.answers))
    visit.answer(item, { action: "right", together: row.key, undo: "common" });
  visit.answer(row, { action: "right", undo: "common" });
  visit.forget(two);
  expect(openItems(row, visit.answers)).toEqual([two]);
  expect(visit.answers[row.key]).toBeUndefined();
  visit.answer(row, { action: "right", undo: "common" });
  visit.forget(row);
  expect(openItems(row, visit.answers)).toEqual(row.items.slice(1));
  expect(visit.answers[one.key]?.undo).toBe("earlier");
});

test("after a group splits it stays in place, late questions come at the end", () => {
  needsMock.show("crowded");
  const group = needsMock.rows.find((r) => r.kind === "edit") as Need;
  const one = group.items[0] as Need;
  const next = needsMock.rows.find((r) => r.kind === "two_values") as Need;
  const rows = reconcile([group], [one, { ...next, late: true }], {});
  expect(rows).toHaveLength(1);
  expect(rows[0]?.items).toEqual([one]);
  expect(reconcile(rows, [next, one], {}).map((r) => r.key)).toEqual([group.key, next.key]);
});

test("a new group is never covered by yesterday's common answer", () => {
  needsMock.show("import");
  const row = needsMock.rows[0] as Need;
  const visit = new Visit();
  for (const item of row.items) visit.answer(item, { action: "left", undo: "common" });
  const items = row.items.map((item) => ({ ...item, key: item.key + "-next" }));
  const next = { ...row, items, key: "import:g:file.1234abcd" };
  const old = { ...row, key: "import:g:file.12345678" };
  visit.answer(old, { action: "left", undo: "common" });
  const rows = reconcile([old], [next], visit.answers);
  expect(rows.map((r) => r.key)).toEqual([old.key, next.key]);
  expect(openItems(rows[1] as Need, visit.answers)).toEqual(items);
});

test("a slow answer spins after 300 ms and times out after 15 seconds", async () => {
  vi.useFakeTimers();
  try {
    const { result } = renderHook(useGuard);
    const aborted = vi.fn();
    act(() => {
      void result.current.run("right", (signal) => {
        signal.addEventListener("abort", aborted);
        return new Promise<void>(() => {});
      });
    });
    expect(result.current.wheel).toBe("");
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(result.current.wheel).toBe("right");
    await act(() => vi.advanceTimersByTimeAsync(14_700));
    expect(aborted).toHaveBeenCalledOnce();
    expect(result.current.error).toBe("news.failed");
    expect(result.current.busy).toBe("");
  } finally {
    vi.useRealTimers();
  }
});

test("the keyboard answers only the focused child, returns focus and guards the new word", async () => {
  needsMock.show("import");
  const user = userEvent.setup();
  const { container } = await renderWithApp(<NewsPage />, "/news");
  await user.click(await screen.findByRole("button", { name: /^«campus.*меняет/ }));
  const first = await screen.findByRole("link", { name: "Высота опоры" });
  const row = first.closest("li") as HTMLElement;
  row.focus();
  fireEvent.keyDown(row, { code: "Digit2" });
  expect(needsMock.gone.size).toBe(0);
  await new Promise((resolve) => setTimeout(resolve, HOLD + 10));
  fireEvent.keyDown(row, { code: "Digit2" });
  const back = await within(row).findByRole("button", { name: "Отменить" });
  await waitFor(() => expect(back).toHaveFocus());
  await user.dblClick(back);
  expect(needsMock.gone.size).toBe(1);
  expect(container.querySelector(".needs [title]")).toBeNull();
  expect(screen.getByRole("button", { name: /^«campus.*меняет.*2/ })).toBeVisible();
});

test("a stop that stands alone answers only to its own key", async () => {
  needsMock.show("paid");
  const lost = needsMock.rows[0] as Need;
  lost.values = { ...lost.values, reason: "lost", clients: [], cost: null, total_cost: null };
  const sent: string[] = [];
  server.use(
    http.post("*/api/v1/catalyst/jobs/:id/actions", async ({ params, request }) => {
      sent.push(((await request.json()) as { action: string }).action);
      return HttpResponse.json({ id: params.id, state: "cancelled", version: 5 });
    }),
  );
  await renderWithApp(<NewsPage />, "/news");
  const stop = await screen.findByRole("button", { name: /^Остановить,/ });
  expect(stop).toHaveAttribute("aria-keyshortcuts", "1");
  const row = stop.closest("li") as HTMLElement;
  row.focus();
  await new Promise((resolve) => setTimeout(resolve, HOLD + 10));
  fireEvent.keyDown(row, { code: "Enter" });
  fireEvent.keyDown(row, { code: "Digit2" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sent).toEqual([]);
  fireEvent.keyDown(row, { code: "Digit1" });
  expect(await screen.findByText("Остановлено")).toBeVisible();
  expect(sent).toEqual(["cancel"]);
});

test.each([
  ["ru", "Каталист не подключён", "Войти"],
  ["en", "Catalyst is not connected", "Sign in"],
])("the sign-in names the program below the connection state in %s", (lang, question, label) => {
  const row = samples("login")[0] as Need;
  const view = describeNeed(row, i18n.getFixedT(lang), lang);
  expect(view.question).toBe(question);
  expect(view.facts).toEqual([{ text: "Claude Code" }]);
  expect(view.buttons).toEqual([{ label, action: "right" }]);
});

test("a login stops being cancellable as soon as the agent signs in", () => {
  needsMock.show("login");
  const row = needsMock.rows[0] as Need;
  const visit = new Visit();
  visit.answer(row, { action: "waiting", undo: "login" });
  expect(visit.stack).toEqual([row.key]);
  visit.answer(row, { action: "right" });
  expect(visit.stack).toEqual([]);
});

test("a refusal stays beside the facts and an answer elsewhere names the person", async () => {
  needsMock.show("edit");
  needsMock.refuse = "changed";
  const user = userEvent.setup();
  await renderWithApp(<NewsPage />);
  const button = await screen.findByRole("button", { name: /^Принять,/ });
  await user.click(button);
  const alert = await screen.findByRole("alert");
  expect(alert.parentElement).toHaveTextContent(/Не получилось.*186/);
  needsMock.refuse = "already";
  await new Promise((resolve) => setTimeout(resolve, HOLD + 10));
  await user.click(button);
  expect(await screen.findByText("Принято · Ирина Волкова")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull();
});

function phoneWindow() {
  // The window can stay active even while removal of the focused button leaves focus on the body.
  const active = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const match = window.matchMedia.bind(window);
  const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const result = match(query);
    if (query === "(width < 44rem)") Object.defineProperty(result, "matches", { value: true });
    return result;
  });
  return {
    active,
    restore() {
      media.mockRestore();
      active.mockRestore();
    },
  };
}

test.each(["list", "comparison"])("a retry in the document settles the %s only on success", async (entry) => {
  needsMock.show("two_values");
  needsMock.refuse = "changed";
  const { key } = needsMock.rows[0] as Need;
  const phone = phoneWindow();
  try {
    const user = userEvent.setup();
    const list = entry === "list";
    await renderWithApp(list ? <NewsPage /> : <Values item={key} />, "/news");
    await user.click(await screen.findByRole("button", { name: /^Паспорт канатной дороги/ }));
    const panel = screen.getByRole("complementary", { name: "Паспорт канатной дороги" });
    const answer = within(panel).getByRole("button", { name: list ? /^12 м\/с,/ : "Верно это" });
    await user.click(answer);
    expect(await screen.findByRole("alert")).toBe(within(panel).getByRole("alert"));
    expect(answer).toHaveFocus();
    expect(needsMock.gone.size).toBe(0);
    needsMock.refuse = null;
    await ready();
    await user.keyboard("{Enter}");
    const undo = await screen.findByRole("button", { name: "Отменить" });
    await waitFor(() => expect(undo).toHaveFocus());
    expect(needsMock.gone.has(key)).toBe(true);
    expect(panel).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    await ready();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(needsMock.gone.has(key)).toBe(false));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull());
    expect(await screen.findByRole("button", { name: /^Паспорт канатной дороги/ })).toBeEnabled();
  } finally {
    phone.restore();
  }
});

test.each(["list", "comparison"])("an answer elsewhere leaves the inactive %s alone", async (entry) => {
  needsMock.show("two_values");
  needsMock.refuse = "already";
  const { key } = needsMock.rows[0] as Need;
  const phone = phoneWindow();
  try {
    const user = userEvent.setup();
    const list = entry === "list";
    await renderWithApp(list ? <NewsPage /> : <Values item={key} />, "/news");
    await user.click(await screen.findByRole("button", { name: /^Паспорт канатной дороги/ }));
    const panel = screen.getByRole("complementary", { name: "Паспорт канатной дороги" });
    server.use(
      http.post("*/api/v1/needs/:key", () => {
        phone.active.mockReturnValue(false);
      }),
    );
    await user.click(within(panel).getByRole("button", { name: list ? /^12 м\/с,/ : "Верно это" }));
    await waitFor(() => expect(panel).not.toBeInTheDocument());
    expect(screen.getByText(/Выбрано.*Ирина Волкова/)).toBeVisible();
    expect(document.activeElement).toBe(document.body);
  } finally {
    phone.restore();
  }
});

test.each(["list", "comparison"])(
  "the changed value moves focus off the %s answer on return",
  async (entry) => {
    needsMock.show("two_values");
    const row = needsMock.rows[0] as Need;
    const next = structuredClone(row);
    next.key += ".22222222";
    const side = values(next, "two_values").sides[0];
    if (!side) throw new Error("Missing first side");
    side.value.amount = 18;
    const phone = phoneWindow();
    try {
      const user = userEvent.setup();
      const list = entry === "list";
      const { client } = await renderWithApp(list ? <NewsPage /> : <Values item={row.key} />, "/news");
      await user.click(await screen.findByRole("button", { name: /^Паспорт канатной дороги/ }));
      const panel = screen.getByRole("complementary", { name: "Паспорт канатной дороги" });
      const answer = within(panel).getByRole("button", { name: list ? /^12 м\/с,/ : "Верно это" });
      expect(await within(panel).findByRole("button", { name: "Следующая страница" })).toBeEnabled();
      await user.tab();
      await user.tab();
      await user.tab();
      expect(answer).toHaveFocus();
      phone.active.mockReturnValue(false);
      needsMock.rows = [next];
      await act(() => client.refetchQueries({ queryKey: ["needs"] }));
      const notice = await within(panel).findByRole("alert");
      expect(document.activeElement).toBe(answer);
      window.dispatchEvent(new Event("focus"));
      expect(document.activeElement).toBe(answer);
      phone.active.mockReturnValue(true);
      window.dispatchEvent(new Event("focus"));
      expect(notice).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(needsMock.gone.size).toBe(0);
    } finally {
      phone.restore();
    }
  },
);

test.each(["profile", "answer"])("settings return to the %s after a revision", async (opener) => {
  needsMock.show("two_values");
  const row = needsMock.rows[0] as Need;
  needsMock.rows = [row, { ...row, key: `two_values:${id(1234)}` }];
  const phone = phoneWindow();
  const settings = document.createElement("div");
  settings.className = "modal-overlay";
  settings.tabIndex = -1;
  try {
    const user = userEvent.setup();
    const { client } = await renderWithApp(
      <>
        <button type="button">Profile</button>
        <NewsPage />
      </>,
      "/news",
    );
    const profile = screen.getByRole("button", { name: "Profile" });
    const sheets = await screen.findAllByRole("listitem");
    const [first, second] = sheets;
    if (!first || !second) throw new Error("Missing questions");
    const title = within(first).getByRole("link");
    const answer = within(second).getByRole("button", { name: /^12 м\/с,/ });
    const back = opener === "profile" ? profile : answer;
    back.focus();
    document.body.append(settings);
    settings.focus();
    for (const sheet of sheets) sheet.setAttribute("inert", "");
    needsMock.rows = needsMock.rows.map((item) => ({ ...item, key: `${item.key}.22222222` }));
    await act(() => client.refetchQueries({ queryKey: ["needs"] }));
    const notices = await screen.findAllByRole("alert", { hidden: true });
    expect(notices).toHaveLength(2);
    expect(settings).toHaveFocus();
    await act(() => settings.remove());
    await act(() => {
      for (const sheet of sheets) sheet.removeAttribute("inert");
    });
    expect(document.activeElement).toBe(document.body);
    back.focus();
    if (opener === "profile") {
      expect(profile).toHaveFocus();
      await user.tab();
      expect(title).toHaveFocus();
    } else {
      expect(notices[1]).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(needsMock.gone.size).toBe(0);
      title.focus();
      expect(title).toHaveFocus();
    }
  } finally {
    settings.remove();
    phone.restore();
  }
});

test("a second press cannot post the refused revision while the next read is pending", async () => {
  needsMock.show("two_values");
  const row = needsMock.rows[0] as Need;
  const sent: string[] = [];
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reading = false;
  server.use(
    http.post("*/api/v1/needs/:key", ({ params }) => {
      sent.push(String(params.key));
      return problem(409, "changed");
    }),
    http.get("*/api/v1/needs", async () => {
      if (!sent.length) return;
      reading = true;
      await pending;
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<NewsPage />, "/news");
  try {
    const answer = await screen.findByRole("button", { name: /^12 м\/с,/ });
    await user.click(answer);
    await waitFor(() => expect(reading).toBe(true));
    await ready();
    await user.click(answer);
    expect(sent).toEqual([row.key]);
  } finally {
    release();
  }
  expect(await screen.findByRole("alert")).toHaveTextContent("Не получилось");
  expect(sent).toEqual([row.key]);
});

for (const entry of ["list", "comparison"]) {
  test.each(["version", "removed"])(`the %s source closes with an explanation in ${entry}`, async (why) => {
    needsMock.show("two_values");
    const row = needsMock.rows[0] as Need;
    const next = structuredClone(row);
    row.key += ".11111111";
    next.key += ".22222222";
    const first = values(next, "two_values").sides[0];
    if (!first?.place) throw new Error("Missing citation");
    if (why === "version") first.place.version = 2;
    else first.place = null;
    first.value.amount = 18;
    const sent: string[] = [];
    server.use(
      http.post("*/api/v1/needs/:key", ({ params }) => {
        sent.push(String(params.key));
        needsMock.rows = [next];
        return problem(409, "changed");
      }),
    );
    const user = userEvent.setup();
    const list = entry === "list";
    await renderWithApp(list ? <NewsPage /> : <Values item={row.key} />, "/news");
    await user.click(await screen.findByRole("button", { name: /^Паспорт канатной дороги/ }));
    const panel = screen.getByRole("complementary", { name: "Паспорт канатной дороги" });
    const answers = screen.getAllByRole("button", { name: list ? /^12 м\/с,/ : "Верно это" });
    const answer = answers[0];
    if (!answer) throw new Error("Missing answer");
    // Removing the focused answer in jsdom also resets hasFocus, even in an active window.
    const active = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      await user.click(answer);
      const message = await screen.findByText(
        why === "version"
          ? "Вопрос и источник изменились. Сверьте значения заново."
          : "Вопрос изменился. Прежнего источника больше нет.",
      );
      expect(message).toHaveFocus();
      expect(panel).not.toBeInTheDocument();
      expect(screen.getAllByRole("alert")).toEqual([message]);
      await user.keyboard("{Enter}");
      expect(sent).toEqual([row.key]);
    } finally {
      active.mockRestore();
    }
  });
}

test("granting access needs a second press and the code is only in the question", async () => {
  needsMock.show("signin");
  const user = userEvent.setup();
  await renderWithApp(<NewsPage />, "/news");
  await user.click(await screen.findByRole("button", { name: /^Выбрать доступ,/ }));
  const dialog = await screen.findByRole("dialog", { name: "Доступ для Claude" });
  const allow = within(dialog).getByRole("button", { name: "Разрешить" });
  await waitFor(() => expect(allow).toBeEnabled());
  expect(allow).toHaveClass("button--primary");
  expect(within(dialog).getByRole("button", { name: "Отказать" })).toHaveClass("button--ghost");
  expect(dialog).toHaveTextContent("Свои");
  expect(dialog).toHaveTextContent("Облачные");
  expect(screen.queryByText("K7M-2QX")).toBeNull();
  await user.click(allow);
  expect(await screen.findByText("K7M-2QX")).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  const copy = screen.getByRole("button", { name: /^Скопировать код,/ });
  await waitFor(() => expect(copy).toHaveFocus());
  await user.click(screen.getByRole("button", { name: /^Отменить,/ }));
  expect(await screen.findByText("Отказано")).toBeVisible();
});

test.each(["Прибрать", "Не надо"])("the offer about old walls leaves after %s", async (label) => {
  needsMock.show("tidy");
  const user = userEvent.setup();
  await renderWithApp(<NewsPage />);
  await user.click(await screen.findByRole("button", { name: new RegExp("^" + label + ",") }));
  await waitFor(() => expect(needsMock.gone.size).toBe(1));
  expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull();
});

test("tidied records have a way back and the comparison groups stay out", async () => {
  needsMock.show("usual");
  const user = userEvent.setup();
  const visit = new Visit();
  const day = needsMock.done.find((item) => item.group === "tidied")?.day;
  visit.open.add("done");
  visit.open.add(day + "/tidied");
  await renderWithApp(<Done visit={visit} fresh={1} />);
  const name = await screen.findByText("Порядок осмотра дороги весной");
  const row = within(name.closest("li") as HTMLElement);
  expect(screen.getAllByRole("button", { name: /^Прибрал записи/ })).toHaveLength(1);
  expect(screen.queryByText(/Сравнил с документами|Не нашёл подтверждения/)).toBeNull();
  row.getByRole("button", { name: "Вернуть" }).focus();
  await user.keyboard("{Enter}");
  expect(await row.findByRole("button", { name: "Отменить" })).toHaveFocus();
  await ready();
  await user.keyboard("{Enter}");
  expect(await row.findByRole("button", { name: "Вернуть" })).toHaveFocus();
  expect(needsMock.doneSeen).toBe(true);
});

test("a successful backup replaces the question with the time and needs no undo", async () => {
  needsMock.show("backup");
  const user = userEvent.setup();
  await renderWithApp(<NewsPage />);
  await user.click(await screen.findByRole("button", { name: /^Повторить,/ }));
  expect(await screen.findByText("Бэкап сделан", {}, { timeout: 4000 })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull();
});

test("a failed backup goes to its own route and gives the new reason", async () => {
  needsMock.show("backup");
  autobackupMock.ends = "full";
  const user = userEvent.setup();
  await renderWithApp(<NewsPage />);
  await user.click(await screen.findByRole("button", { name: /^Повторить,/ }));
  const alert = await screen.findByRole("alert", {}, { timeout: 4000 });
  expect(alert).toHaveTextContent("На диске нет места");
  expect(screen.queryByText("Позже")).toBeNull();
});

test("агенты теперь только читают облачные кристаллы: сказано один раз, «Вернуть» возвращает", async () => {
  const user = userEvent.setup();
  const told = "Агенты теперь только читают облачные кристаллы.";
  rightsMock.state.due = true;
  const first = await renderWithApp(<NewsPage />, "/");
  expect(await screen.findByText(told)).toBeInTheDocument();
  expect(screen.queryByText("Вопросов к вам нет")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  expect(await screen.findByText("Как было")).toBeInTheDocument();
  expect(screen.queryByText(told)).toBeNull();
  first.unmount();

  rightsMock.state.due = true;
  await renderWithApp(<NewsPage />, "/");
  await user.click(await screen.findByRole("button", { name: "Хорошо" }));
  expect(await screen.findByText("Вопросов к вам нет")).toBeInTheDocument();
  expect(screen.queryByText(told)).toBeNull();
  expect(rightsMock.state.answers).toEqual(["undo", "ok"]);
});

test("arrow keys still scroll when there is no question to focus", async () => {
  needsMock.show("usual");
  await renderWithApp(<NewsPage />, "/news");
  await screen.findByText("Вопросов к вам нет");
  const heading = screen.getByRole("heading", { name: "Новое" });
  heading.focus();
  expect(fireEvent.keyDown(heading, { code: "ArrowDown" })).toBe(true);
});

test("opening settings from another question does not announce an undo", async () => {
  needsMock.show("backup");
  needsMock.rows.push(...samples("tidy"));
  const user = userEvent.setup();
  const { container } = await renderWithApp(<NewsPage />, "/news");
  await user.click(await screen.findByRole("button", { name: /^Не надо,/ }));
  const status = container.querySelector(".news-page > [role=status]");
  await waitFor(() => expect(status).not.toBeEmptyDOMElement());
  const message = status?.textContent;
  try {
    await user.click(screen.getByRole("button", { name: /^Бэкап не получился/ }));
    expect(status?.textContent).toBe(message);
  } finally {
    act(() => settingsWindow.close());
  }
});

test("a settled question has a way back when its address is reopened", async () => {
  needsMock.show("usual");
  await renderWithApp(<Values item="settled" />, "/news/settled");
  expect(await screen.findByRole("heading", { name: "Отвечено" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Новое" })).toHaveAttribute("href", "/news");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a link taken back keeps its undo on return even when the day has disappeared", async () => {
  needsMock.show("usual");
  needsMock.done = needsMock.done.filter((item) => item.group === "linked").slice(0, 1);
  const visit = new Visit();
  visit.open.add("done");
  visit.open.add(needsMock.done[0]?.day + "/linked");
  const user = userEvent.setup();
  const first = await renderWithApp(<Done visit={visit} fresh={0} />);
  await user.click(await screen.findByRole("button", { name: "Убрать" }));
  await screen.findByRole("button", { name: "Отменить" });
  first.unmount();
  await renderWithApp(<Done visit={visit} fresh={0} />);
  const back = await screen.findByRole("button", { name: "Отменить" });
  expect(screen.queryByRole("button", { name: "Убрать" })).toBeNull();
  await user.click(back);
  expect(await screen.findByRole("button", { name: "Убрать" })).toBeVisible();
  expect(needsMock.gone.size).toBe(0);
});

test.each(["refuted", "two_values"] as const)("Catalyst stands by his own find: %s", async (kind) => {
  needsMock.show(kind);
  const { container } = await renderWithApp(<NewsPage />);
  const sign = () => container.querySelector(`[data-question^="${kind}:"] .need-sign [data-catalyst]`);
  await waitFor(() => expect(sign()).toHaveAttribute("aria-hidden", "true"));
});

test("a repeat Catalyst found names both records, and one press takes the merge back", async () => {
  needsMock.show("double");
  const user = userEvent.setup();
  await renderWithApp(<NewsPage />);
  const found = "Каталист нашёл повтор: «Опора 4» и «Опора № 4»";
  const merge = await screen.findByRole("button", { name: `Объединить, ${found}` });
  const row = within(merge.closest("li") as HTMLElement);
  expect(row.getByText(found)).toBeVisible();
  expect(row.getByText("Текст, источники")).toBeVisible();
  // his own figure, and not the sign of a program nobody knows
  expect(merge.closest("li")?.querySelector(".need-sign .cr")).not.toBeNull();
  // one name for both stands once
  expect(screen.getByText("Каталист нашёл повтор: «Уход за кабинами»")).toBeVisible();
  await user.click(merge);
  expect(await row.findByText("Объединено")).toBeVisible();
  await ready();
  await user.click(row.getByRole("button", { name: "Отменить" }));
  await ready();
  await user.click(await row.findByRole("button", { name: `Оставить обе, ${found}` }));
  expect(await row.findByText("Остались обе")).toBeVisible();
});

test("repeats in a group are called so once, over their names, whole for a reader", async () => {
  needsMock.show("doubles");
  const user = userEvent.setup();
  await renderWithApp(<NewsPage />);
  await user.click(await screen.findByRole("button", { name: /^Каталист нашёл повторы:\s4/ }));
  const first = "Расстояние от первой опоры до верхней станции по проекту дороги";
  const link = await screen.findByRole("link", {
    name: `«${first}» и «Длина трассы»`,
  });
  expect(link).toHaveTextContent(/^«Расстояние .*…» и «Длина трассы»$/);
  expect(screen.getAllByRole("button", { name: /^Объединить, «/ })).toHaveLength(4);
  expect(screen.getByRole("button", { name: /^Объединить все, / })).toBeVisible();
});

const ready = () => new Promise((resolve) => setTimeout(resolve, HOLD + 20));

test("a partial undo of three leaves only the changed row without a button", async () => {
  needsMock.show("usual");
  const user = userEvent.setup();
  const visit = new Visit();
  visit.open.add("done");
  visit.open.add(needsMock.done.find((item) => item.group === "merged")?.day + "/merged");
  await renderWithApp(<Done visit={visit} fresh={0} />);
  await user.click(await screen.findByRole("button", { name: "Вернуть всё" }));
  await ready();
  await user.click(within(screen.getByRole("status")).getByRole("button", { name: "Вернуть" }));
  const back = await screen.findByRole("button", { name: "Отменить" });
  needsMock.moved = 1;
  await ready();
  await user.click(back);
  expect(await screen.findByText("Возвращено 1 из 3")).toBeVisible();
  expect(screen.getAllByRole("button", { name: "Вернуть" })).toHaveLength(2);
  expect(screen.getByText("Менялась позже")).toBeVisible();
});

test("a group of one thing has the button of the thing only", async () => {
  needsMock.show("usual");
  const visit = new Visit();
  visit.open.add("done");
  visit.open.add(needsMock.done.find((item) => item.group === "tidied")?.day + "/tidied");
  await renderWithApp(<Done visit={visit} fresh={0} />);
  expect(await screen.findByRole("button", { name: "Вернуть" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Вернуть всё" })).toBeNull();
});

test("a new link between presses requires a new question", async () => {
  needsMock.show("usual");
  const user = userEvent.setup();
  const visit = new Visit();
  const link = needsMock.done.find((item) => item.group === "linked");
  if (!link) throw new Error("missing link");
  visit.open.add("done");
  visit.open.add(link.day + "/linked");
  await renderWithApp(<Done visit={visit} fresh={0} />);
  await user.click(await screen.findByRole("button", { name: "Убрать все" }));
  expect(screen.getByText("Убрать 8 связей?")).toBeVisible();
  needsMock.done.push({ ...link, row: { ...link.row, key: "linked:new" } });
  await ready();
  await user.click(within(screen.getByRole("status")).getByRole("button", { name: "Убрать" }));
  expect(await screen.findByText("Убрать 9 связей?")).toBeVisible();
  expect(screen.getByRole("button", { name: "Нет" })).toHaveFocus();
  expect(needsMock.gone.size).toBe(0);
});

test("a link taken back in a long list stays in the first eight with its undo", async () => {
  needsMock.show("usual");
  const user = userEvent.setup();
  const link = needsMock.done.find((item) => item.group === "linked");
  if (!link) throw new Error("missing link");
  needsMock.done.push({ ...link, row: { ...link.row, key: "linked:last" } });
  const visit = new Visit();
  visit.open.add("done");
  visit.open.add(link.day + "/linked");
  const first = await renderWithApp(<Done visit={visit} fresh={0} />);
  await user.click((await screen.findAllByRole("button", { name: "Убрать" }))[0] as HTMLElement);
  await screen.findByRole("button", { name: "Отменить" });
  first.unmount();
  await renderWithApp(<Done visit={visit} fresh={0} />);
  await screen.findByRole("button", { name: "Ещё 1" });
  expect(screen.getByRole("button", { name: "Отменить" })).toBeVisible();
});

test("the way from the journal opens what Catalyst did, and it can be closed again", async () => {
  needsMock.show("usual");
  server.use(...chatHandlers({ ...sampleTalk(), unanswered: [], jobs: [] }));
  const user = userEvent.setup();
  await renderWithApp(<NewsPage did />, "/news");
  const did = await screen.findByRole("button", { name: /^Каталист разобрал/ });
  await waitFor(() => expect(did).toHaveAttribute("aria-expanded", "true"));
  await user.click(did);
  expect(did).toHaveAttribute("aria-expanded", "false");
});
