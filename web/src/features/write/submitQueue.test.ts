import { act, renderHook } from "@testing-library/react";
import { writeLog } from "../../mocks/handlers-d";
import {
  BRIEF_MS,
  enqueue,
  flushAll,
  hush,
  landing,
  landSaves,
  lands,
  noAnswer,
  packetOf,
  remark,
  resetQueue,
  say,
  takeBack,
  UNDO_MS,
  undo,
  usePending,
  wayOf,
} from "./submitQueue";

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

test("на отмену принятой правки голосом есть шесть секунд", () => {
  vi.useFakeTimers();
  const run = vi.fn(async () => {});
  enqueue({ ...meta, label: "Текст", body: { ...body("Текст"), reason: "voice" }, run });
  vi.advanceTimersByTime(5999);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledOnce();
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

test("a refused move says what did not happen; without a connection it can be tried again", async () => {
  const { ApiError } = await import("../../api/errors");
  const { renderHook } = await import("@testing-library/react");
  const { dismissFailure, useFailures } = await import("./submitQueue");
  const failures = renderHook(() => useFailures());
  const offline = new ApiError(0, "Нет связи со службой amemo.");
  const move = { ...meta, kind: "move", label: "Перенос", body: { proposals: [], links: [] } };
  const forbidden = new ApiError(403, "Ваша роль не даёт это сделать.", undefined, "forbidden");
  enqueue({ ...move, apply: () => Promise.reject(forbidden), revert: async () => {} });
  await vi.waitFor(() => expect(failures.result.current).toHaveLength(1));
  expect(failures.result.current[0]?.text).toBe("Не перенесено. Ваша роль не даёт это сделать");
  expect(failures.result.current[0]?.go).toBeUndefined();
  dismissFailure(failures.result.current[0]?.id ?? "");
  // the undo of a move has its own words, and trying again undoes it, not moves it once more
  const apply = vi.fn(async () => {});
  const revert = vi.fn(async () => {}).mockRejectedValueOnce(offline);
  undo(enqueue({ ...move, apply, revert }));
  await vi.waitFor(() => expect(failures.result.current[0]?.text).toBe("Не отменено: нет связи"));
  expect(failures.result.current[0]?.go?.word).toBe("Повторить");
  failures.result.current[0]?.go?.press();
  await vi.waitFor(() => expect(revert).toHaveBeenCalledTimes(2));
  expect(apply).toHaveBeenCalledOnce();
});

test("a caller's onIssues still gets the refusal, and no line is added", async () => {
  const { ApiError } = await import("../../api/errors");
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
  const refusal = [[], "Ваша роль не даёт это сделать.", expect.any(ApiError)];
  await vi.waitFor(() => expect(issues.mock.calls).toEqual([refusal]));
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

test("the server of a crystal that was not asked has refused nothing", async () => {
  const { ApiError } = await import("../../api/errors");
  const silent = (code: string) => noAnswer(new ApiError(409, "", undefined, code));
  const codes = ["needs_connection", "first_read_running", "private_record"];
  expect(codes.map(silent)).toEqual([true, true, false]);
});

const NOTE = "0193b7c2-5e1a-7d40-9f2e-00000000001e";
/** A text of a stored record whose names are asked: go makes its packet. */
function ending(label = "Мачта") {
  let go: () => void = () => {};
  const asked = new Promise<void>((done) => {
    go = done;
  });
  const proposals = [{ ...body(label).proposals[0], target: "atom" as const, record_id: NOTE }];
  const made = vi.fn();
  lands(NOTE, async (there) => {
    await asked;
    if (!there()) return undefined;
    made();
    return enqueue({ ...meta, label, body: { proposals: proposals as never, links: [] } });
  });
  return { go, made };
}

test("a text whose editor is gone is on its way before its packet is made, and then has its time to undo", async () => {
  const { go } = ending();
  expect(landing(NOTE)).toBe(true);
  expect(wayOf(NOTE)).toBe("going");
  go();
  await vi.waitFor(() => expect(wayOf(NOTE)).toBe("waits"));
  expect(packetOf(NOTE)?.payload).toMatchObject({ label: { ru: "Мачта" } });
  expect(writeLog).toEqual([]);
});

test("what waits for the saves of a record waits for a text whose packet is not made yet, too", async () => {
  const { go } = ending();
  const landed = vi.fn();
  void landSaves(NOTE).then(landed);
  await Promise.resolve();
  expect(landed).not.toHaveBeenCalled();
  go();
  // made, and sent at once: nobody waits for its time to undo
  await vi.waitFor(() => expect(landed).toHaveBeenCalledWith({ kept: false, refused: false }));
  expect(writeLog).toEqual(["submit"]);
  expect(landing(NOTE)).toBe(false);
});

test("a packet made after the page was hidden goes out at once", async () => {
  const { go } = ending();
  flushAll();
  go();
  await vi.waitFor(() => expect(writeLog).toEqual(["submit"]));
});

test("an emptied queue makes no packet any more", async () => {
  const { go, made } = ending();
  resetQueue();
  go();
  await Promise.resolve();
  await Promise.resolve();
  expect(made).not.toHaveBeenCalled();
});

test("«Отменить» tells the one who sent, and the line with «Вернуть» goes when the editor opens", async () => {
  const undone = vi.fn();
  undo(enqueue({ ...meta, label: "Раз", body: body("Раз"), onUndo: undone }));
  expect(undone).toHaveBeenCalledTimes(1);
  const back = vi.fn();
  const lines = renderHook(() => usePending());
  say("atm:1", "Отменено", "Вернуть", back);
  lines.rerender();
  expect(lines.result.current.map((x) => [x.toast, x.button])).toEqual([["Отменено", "Вернуть"]]);
  undo(lines.result.current[0]?.id ?? "");
  await vi.waitFor(() => expect(back).toHaveBeenCalledTimes(1));
  say("atm:1", "Отменено", "Вернуть", back);
  hush("atm:2");
  lines.rerender();
  expect(lines.result.current).toHaveLength(1);
  hush("atm:1");
  lines.rerender();
  expect(lines.result.current).toEqual([]);
});

test("a fourth line sends the oldest one early", () => {
  const sent = ["Раз", "Два", "Три", "Четыре"].map((label) => {
    const run = vi.fn(() => Promise.resolve());
    enqueue({ ...meta, label, body: body(label), run });
    return run;
  });
  expect(sent.map((x) => x.mock.calls.length)).toEqual([1, 0, 0, 0]);
});

test("a hidden page cuts the time to undo on a phone alone", () => {
  const run = vi.fn(() => Promise.resolve());
  enqueue({ ...meta, label: "Раз", body: body("Раз"), run });
  const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const touch = vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(run).not.toHaveBeenCalled();
  touch.mockReturnValue({ matches: true } as MediaQueryList);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(run).toHaveBeenCalledTimes(1);
  hidden.mockRestore();
  touch.mockRestore();
});

test("a text taken back within its time does not go out, one already sent is not taken back", async () => {
  const onSend = vi.fn();
  const change = { ...body("Мачта").proposals[0], target: "atom" as const, record_id: NOTE };
  const text = { ...meta, label: "Мачта", body: { proposals: [change] as never, links: [] } };
  enqueue({ ...text, key: "edit:0123456789abcdef:1", onSend });
  expect(takeBack(NOTE)).toBe(true);
  expect(landing(NOTE)).toBe(false);
  flushAll();
  expect(onSend).not.toHaveBeenCalled();
  // one whose packet is not made yet
  const { go, made } = ending();
  expect(takeBack(NOTE)).toBe(true);
  go();
  await Promise.resolve();
  await Promise.resolve();
  expect(made).not.toHaveBeenCalled();
  enqueue({ ...text, key: "edit:0123456789abcdef:2", onSend });
  flushAll();
  expect(takeBack(NOTE)).toBe(false);
  await vi.waitFor(() => expect(landing(NOTE)).toBe(false));
});

test("a typed text goes out under its own key, and is told what went", async () => {
  const spy = vi.spyOn(globalThis, "fetch");
  const onSend = vi.fn();
  enqueue({ ...meta, label: "Мачта", body: body("Мачта"), key: "edit:0123456789abcdef:7", onSend });
  flushAll();
  await vi.waitFor(() => expect(writeLog).toEqual(["submit"]));
  const sent = JSON.parse(String(spy.mock.calls[0]?.[1]?.body)) as object;
  expect(sent).toEqual({ ...onSend.mock.calls[0]?.[0], client_key: "edit:0123456789abcdef:7" });
  spy.mockRestore();
});

test("a line that is only read goes after 2.4 s, one with a button after eight", () => {
  vi.useFakeTimers();
  const lines = renderHook(() => usePending());
  act(() => {
    say("one", "Moved", "Undo", vi.fn());
    remark("Copied");
  });
  act(() => void vi.advanceTimersByTime(BRIEF_MS));
  expect(lines.result.current.map((p) => p.toast)).toEqual(["Moved"]);
  act(() => void vi.advanceTimersByTime(UNDO_MS - BRIEF_MS));
  expect(lines.result.current).toEqual([]);
});

test("a deed refused by the page itself says why in its own words, and is not offered again as if offline", async () => {
  const { LocalError } = await import("../../api/errors");
  const { useFailures } = await import("./submitQueue");
  const failures = renderHook(() => useFailures());
  const revert = () => Promise.reject(new LocalError("Не записалось, текст у вас"));
  undo(enqueue({ ...meta, label: "Вид", body: { proposals: [], links: [] }, apply: async () => {}, revert }));
  await vi.waitFor(() => expect(failures.result.current).toHaveLength(1));
  expect(failures.result.current[0]?.text).toBe("Не отменено. Не записалось, текст у вас");
  expect(failures.result.current[0]?.go).toBeUndefined();
});
