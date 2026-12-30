// The Zotero section of the settings (spec 9.2): a tick for each group library, what is ticked and no longer in Zotero
// can be unticked, and a reading that failed always says a line. The switch answers by itself: a silent Zotero, a refusal
// and a closed Zotero each show something, and nothing needs a reload.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import type { Choice, View } from "./view";
import { ZoteroSection } from "./ZoteroSection";

type Group = { library: string; name: string };

const base: View = {
  enabled: true,
  picked: [],
  whole: false,
  notes: false,
  read_at: null,
  groups: [],
  job: null,
  zotero: null,
};

/** The section over a service that remembers the ticks; the answer is what the page sent to /zotero/pick. The service
 * answers a tick after `held`. */
async function open(start: Partial<View>, groups: Group[] | null, held?: Promise<void>): Promise<Choice[]> {
  let now: View = { ...base, zotero: { state: "ready", version: "10.0.11" }, ...start };
  const sent: Choice[] = [];
  server.use(
    http.get("*/api/v1/zotero", () => HttpResponse.json(now)),
    http.get("*/api/v1/zotero/collections", () =>
      HttpResponse.json({ collections: [{ key: "C2D3E4F5", name: "Фасады", parent: null }], groups }),
    ),
    http.post("*/api/v1/zotero/pick", async ({ request }) => {
      const body = (await request.json()) as Choice;
      sent.push(body);
      await held;
      const ticks =
        "groups" in body
          ? { groups: body.groups.map((library) => ({ library, enabled: true, read_at: null })) }
          : body;
      now = { ...now, ...ticks };
      return HttpResponse.json({ ...now, zotero: null });
    }),
  );
  await renderWithApp(<ZoteroSection />);
  return sent;
}

test("галочка группы шлёт одни группы, и одной группы хватает для «Прочитать»", async () => {
  const sent = await open({}, [{ library: "group:42", name: "Лаборатория" }]);
  const groups = await screen.findByRole("group", { name: "Группы" });
  expect(screen.getByRole("button", { name: "Прочитать" })).toBeDisabled();
  await userEvent.click(within(groups).getByRole("switch", { name: "Лаборатория" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Прочитать" })).toBeEnabled());
  expect(sent).toEqual([{ groups: ["group:42"] }]);
});

test("две быстрые галочки: вторая не снимает первую, хотя служба ещё не ответила", async () => {
  let answer!: () => void;
  const held = new Promise<void>((done) => {
    answer = done;
  });
  const two = [
    { library: "group:42", name: "Лаборатория" },
    { library: "group:43", name: "Кафедра" },
  ];
  const sent = await open({}, two, held);
  const first = await screen.findByRole("switch", { name: "Лаборатория" });
  await userEvent.click(first);
  await waitFor(() => expect(first).toBeChecked());
  await userEvent.click(screen.getByRole("switch", { name: "Кафедра" }));
  answer();
  await waitFor(() => expect(sent).toEqual([{ groups: ["group:42"] }, { groups: ["group:42", "group:43"] }]));
  await waitFor(() => expect(screen.getByRole("button", { name: "Прочитать" })).toBeEnabled());
  expect(first).toBeChecked();
});

test("отмеченные группа и коллекция, которых в Zotero больше нет, видны и снимаются", async () => {
  const gone = [{ library: "group:57", enabled: true, read_at: "2026-12-27T09:00:00Z" }];
  const sent = await open({ picked: ["C9D9E9F9"], groups: gone }, []);
  await waitFor(() => expect(screen.getByRole("button", { name: "Обновить" })).toBeEnabled());
  await userEvent.click(await screen.findByRole("button", { name: /^Убрать C9D9E9F9/ }));
  await userEvent.click(screen.getByRole("switch", { name: "57: нет в Zotero" }));
  await waitFor(() => expect(sent).toEqual([{ whole: false, picked: [] }, { groups: [] }]));
  await waitFor(() => expect(screen.queryByRole("switch", { name: /нет в Zotero/ })).toBeNull());
});

test("Zotero не отдал группы: коллекции на месте, у групп строка", async () => {
  await open({}, null);
  const groups = await screen.findByRole("group", { name: "Группы" });
  expect(within(groups).getByText("Zotero не ответил.")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("combobox", { name: "Коллекции" }));
  expect(await screen.findByRole("option", { name: "Фасады" })).toBeInTheDocument();
});

test.each([
  ["missing", "Не прочитано."],
  ["bad_answer", "Не прочитано."],
  ["silent", "Zotero не ответил"],
  ["other_zotero", "Это другой Zotero."],
])("чтение не вышло (%s): строка есть всегда", async (error, line) => {
  const at = "2026-12-27T09:00:00Z";
  const job: View["job"] = {
    id: "01900000-0000-7000-8000-000000000001",
    state: "failed",
    total: null,
    done: 0,
    failed: 0,
    result: { error },
    started_at: at,
    finished_at: at,
  };
  await open({ whole: true, job }, []);
  expect(await screen.findByText(line)).toBeInTheDocument();
});

test("переключатель включается сразу, пока Zotero молчит, и выключается обратно", async () => {
  let now: View = { ...base, enabled: false };
  server.use(
    http.get("*/api/v1/zotero", async ({ request }) => {
      // Zotero has not answered the service yet
      if (new URL(request.url).searchParams.has("check")) await new Promise(() => {});
      return HttpResponse.json(now);
    }),
    http.put("*/api/v1/zotero", async ({ request }) => {
      now = { ...now, ...((await request.json()) as { enabled: boolean }) };
      return HttpResponse.json(now);
    }),
  );
  await renderWithApp(<ZoteroSection />);
  await screen.findByRole("button", { name: /Менеджер$/ });
  const user = userEvent.setup();
  await choose(user, "Менеджер", "Zotero");
  expect(await screen.findByText("Ищем Zotero…")).toBeInTheDocument();
  expect(now.whole).toBe(true);
  await choose(user, "Менеджер", "Не выбран");
  await waitFor(() => expect(screen.queryByText("Ищем Zotero…")).toBeNull());
  expect(selectTrigger("Менеджер")).toHaveTextContent("Не выбран");
});

test("служба отказала: переключатель на прежнем месте, причина под ним", async () => {
  server.use(
    http.get("*/api/v1/zotero", () => HttpResponse.json({ ...base, enabled: false })),
    http.put("*/api/v1/zotero", () => HttpResponse.error()),
  );
  await renderWithApp(<ZoteroSection />);
  await screen.findByRole("button", { name: /Менеджер$/ });
  const user = userEvent.setup();
  await choose(user, "Менеджер", "Zotero");
  expect(await screen.findByRole("alert")).toHaveTextContent("amemo не отвечает");
  expect(selectTrigger("Менеджер")).toHaveTextContent("Не выбран");
  expect(selectTrigger("Менеджер")).toBeEnabled();
});

test("Zotero открыли: раздел оживает сам", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    let state: "closed" | "ready" = "closed";
    server.use(
      http.get("*/api/v1/zotero", () => HttpResponse.json({ ...base, zotero: { state, version: null } })),
      http.get("*/api/v1/zotero/collections", () => HttpResponse.json({ collections: [], groups: [] })),
    );
    await renderWithApp(<ZoteroSection />);
    expect(await screen.findByText("Zotero закрыт")).toBeInTheDocument();
    state = "ready";
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(await screen.findByText("Выберите, что читать")).toBeInTheDocument();
    expect(screen.queryByText("Zotero закрыт")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("Zotero не отдал выделения: итог говорит об этом", async () => {
  const at = "2026-12-27T09:00:00Z";
  const job: View["job"] = {
    id: "01900000-0000-7000-8000-000000000002",
    state: "done",
    total: 4,
    done: 4,
    failed: 0,
    result: { new: 4, failed: 0, notes_failed: true },
    started_at: at,
    finished_at: at,
  };
  await open({ whole: true, notes: true, read_at: at, job }, []);
  expect(await screen.findByText("Без выделений")).toBeInTheDocument();
  expect(await screen.findByRole("switch", { name: "Выделения в PDF" })).toBeChecked();
});
