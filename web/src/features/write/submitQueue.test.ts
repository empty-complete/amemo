import { writeLog } from "../../mocks/handlers-d";
import { enqueue, flushAll, landing, landSaves, resetQueue, UNDO_MS, undo } from "./submitQueue";

const body = (label: string) => ({
  proposals: [
    {
      target: "atom" as const,
      payload: { kind: "note", label: { ru: label }, basis: "author" },
      record_id: null,
    },
  ],
  links: [],
});
const meta = { what: "заметка", about: [], kind: "note" };

afterEach(() => {
  resetQueue();
  vi.useRealTimers();
});

test("до конца окна ничего не уходит; «Отменить» — и не уйдёт", async () => {
  vi.useFakeTimers();
  const id = enqueue({ ...meta, label: "Раз", body: body("Раз") });
  vi.advanceTimersByTime(UNDO_MS - 100);
  expect(writeLog).toEqual([]);
  undo(id);
  vi.advanceTimersByTime(UNDO_MS);
  expect(writeLog).toEqual([]);
});

test("по истечении окна пакет уходит, ответ — в onDone", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const done = vi.fn();
  enqueue({ ...meta, label: "Два", body: body("Два"), onDone: done });
  vi.advanceTimersByTime(UNDO_MS);
  vi.useRealTimers();
  await vi.waitFor(() => expect(done).toHaveBeenCalled());
  expect(writeLog).toEqual(["submit"]);
  expect(done.mock.calls[0]?.[0].records[0]).toMatchObject({
    label: "Два",
    created: true,
    status: "verified",
  });
});

test("уход со страницы — сразу и с keepalive", async () => {
  const spy = vi.spyOn(globalThis, "fetch");
  enqueue({ ...meta, label: "Три", body: body("Три") });
  flushAll();
  await vi.waitFor(() => expect(writeLog).toEqual(["submit"]));
  expect(spy.mock.calls[0]?.[1]).toMatchObject({ keepalive: true, method: "POST" });
  spy.mockRestore();
});

test("свой адрес для записи — такая же её правка: карандаш ждёт её, и удавшаяся — не отказ", async () => {
  const change = { target: "atom" as const, payload: { kind: "note" }, record_id: "r1" };
  const run = vi.fn(() => Promise.resolve());
  enqueue({ ...meta, label: "Оформление", body: { proposals: [change], links: [] }, run });
  expect(landing("r1")).toBe(true);
  expect(await landSaves("r1")).toEqual({ kept: false, refused: false });
  expect(run).toHaveBeenCalledTimes(1);
});

test("отказ проверки — замечания с путями", async () => {
  const issues = vi.fn();
  enqueue({ ...meta, label: "", body: body(""), onIssues: issues });
  flushAll();
  await vi.waitFor(() => expect(issues).toHaveBeenCalled());
  expect(issues.mock.calls[0]?.[0]).toContainEqual(
    expect.objectContaining({ path: "label.ru", message: "Нужен заголовок" }),
  );
});

test("an action without onIssues that fails leaves a line with the reason (audit moves-fail-silently)", async () => {
  const { ApiError } = await import("../../api/errors");
  const { renderHook } = await import("@testing-library/react");
  const { useFailures } = await import("./submitQueue");
  const failures = renderHook(() => useFailures());
  enqueue({
    ...meta,
    what: "Перенос",
    label: "Перенос",
    body: { proposals: [], links: [] },
    apply: () =>
      Promise.reject(new ApiError(409, "Нет связи с сервером.", "no connection", "needs_connection")),
    revert: () => Promise.resolve(),
  });
  await vi.waitFor(() => expect(failures.result.current).toHaveLength(1));
  expect(failures.result.current[0]?.text).toBe("Нет связи с сервером");
});

test("a caller's onIssues still gets the refusal, and no line is added", async () => {
  const { ApiError } = await import("../../api/errors");
  const { renderHook } = await import("@testing-library/react");
  const { useFailures } = await import("./submitQueue");
  const failures = renderHook(() => useFailures());
  const issues = vi.fn();
  enqueue({
    ...meta,
    label: "Перенос",
    body: { proposals: [], links: [] },
    apply: () => Promise.reject(new ApiError(403, "Ваша роль не даёт это сделать.", undefined, "forbidden")),
    onIssues: issues,
  });
  await vi.waitFor(() => expect(issues).toHaveBeenCalledWith([], "Ваша роль не даёт это сделать."));
  expect(failures.result.current).toHaveLength(0);
});

test("an edit whose text is already the current one («same: main») is done, not a failure or a divergence", async () => {
  const { server } = await import("../../mocks/node");
  const { HttpResponse, http } = await import("msw");
  server.use(
    http.post("/api/v1/submit", () =>
      HttpResponse.json({
        changeset_id: "0193b000-0000-7000-8000-000000000300",
        complete: true,
        records: [{ label: "Три", same: "main", record_id: "0193b000-0000-7000-8000-000000000301" }],
        queued: [],
        report: { issues: [] },
      }),
    ),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const done = vi.fn();
  const issues = vi.fn();
  enqueue({ ...meta, label: "Три", body: body("Три"), onDone: done, onIssues: issues });
  vi.advanceTimersByTime(UNDO_MS);
  vi.useRealTimers();
  await vi.waitFor(() => expect(done).toHaveBeenCalled());
  expect(done.mock.calls[0]?.[0].records[0].same).toBe("main");
  expect(issues).not.toHaveBeenCalled();
});
