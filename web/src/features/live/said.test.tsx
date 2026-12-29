// What the grey line says of writing with somebody (FINAL 21): each state in its words, one at a time.
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "../../test/render";
import { StateLine } from "../record/StateLine";
import type { Ended, SharedText } from "./collab";
import { useEditedBy, useSharedSaid } from "./said";
import { liveStream } from "./stream";
import type { Together } from "./Together";

function together(over: Partial<Together> = {}): Together {
  return {
    shared: null,
    showing: false,
    body: null,
    typed: { current: null },
    settle: vi.fn(),
    tick: 0,
    question: null,
    waiting: false,
    asked: null,
    agreed: null,
    failed: null,
    apart: null,
    ask: null,
    join: null,
    answer: vi.fn(),
    save: vi.fn(),
    leave: vi.fn(),
    dropCopy: vi.fn(),
    keep: vi.fn(() => true),
    refused: null,
    others: false,
    unsaved: null,
    goOn: vi.fn(),
    drop: vi.fn(),
    ...over,
  };
}

const room = (over: Partial<SharedText> = {}) =>
  ({
    state: "open",
    people: [
      { uid: "a", name: "Анна", n: 1, color: 0 },
      { uid: "b", name: "Борис", n: 2, color: 1 },
    ],
    you: 1,
    variants: 0,
    saved: null,
    ended: null,
    ...over,
  }) as unknown as SharedText;

function Line({ of, alone = null }: { of: Together; alone?: Ended | null }) {
  const said = useSharedSaid(of, alone);
  return said ? <StateLine said={said} /> : <i>тихо</i>;
}

/** The words, the sentence under the mark, and the presses. */
async function line(of: Partial<Together>, alone: Ended | null = null) {
  const { container, unmount } = await renderWithApp(<Line of={together(of)} alone={alone} />);
  await waitFor(() => expect(container.querySelector(".sessline, i")).not.toBeNull());
  const at = container.querySelector(".sessline");
  const said = {
    words: at?.querySelector(".sessline__words, .why__words")?.textContent ?? null,
    why: at?.querySelector("[role=tooltip]")?.textContent ?? null,
    presses: [...(at?.querySelectorAll(".smallbtn") ?? [])].map((b) => b.textContent),
    warn: !!at?.hasAttribute("data-warn"),
  };
  unmount();
  return said;
}
const plain = (words: string | null) => ({ words, why: null, presses: [], warn: false });
const showing = (over: Partial<SharedText> = {}) => ({ shared: room(over), showing: true });

afterEach(() => vi.restoreAllMocks());

describe("the words of a shared text", () => {
  it("why a shared text ended: the words, and a sentence only where one is needed", async () => {
    const alone = "Дальше пишете только вы";
    const why = {
      other_tab: "Эта запись уже открыта для письма в другой вкладке.",
      private: "Личное в общий текст не попадает.",
      too_long: "Текст слишком длинный, чтобы писать вместе.",
      id: "Ссылку на запись ставьте через [[название]].",
      failed: null,
    };
    for (const [failed, text] of Object.entries(why))
      expect(await line({ failed })).toEqual({ ...plain(alone), why: text });
    expect(await line({ failed: "full" })).toEqual(plain("Мест нет, пишете отдельно"));
    expect(await line({ failed: "nobody", asked: "Борис" })).toEqual(plain("Борис больше не пишет"));
    expect(await line({ failed: "nobody" })).toEqual(plain(alone));
    // the room is gone, and the text goes on in the ordinary editor
    expect(await line({}, "not_together")).toEqual(plain(alone));
    expect(await line({}, "other_tab")).toEqual({ ...plain(alone), why: why.other_tab });
  });

  it("no network is one wording: in the room, and for a question that did not go out", async () => {
    const offline = {
      ...plain("Нет сети"),
      why: "Текст сохранён на этом устройстве. Когда появится сеть, он отправится сам.",
    };
    expect(await line({ failed: "offline", ask: vi.fn() })).toEqual(offline);
    expect(await line(showing({ state: "offline" }))).toEqual(offline);
  });

  it("the question is the sentence, with «Да» and «Нет»", async () => {
    const answer = vi.fn();
    await renderWithApp(<Line of={together({ question: ["Борис"], answer })} />);
    expect(await screen.findByText("Борис хочет писать вместе")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Нет" }));
    expect(answer).toHaveBeenLastCalledWith(false);
    await userEvent.click(screen.getByRole("button", { name: "Да" }));
    expect(answer).toHaveBeenLastCalledWith(true);
    const two = await line({ question: ["Анна", "Борис"] });
    expect(two).toEqual({ ...plain("Анна, Борис хотят писать вместе"), presses: ["Да", "Нет"] });
  });

  it("in the room: who is there; news of them for a while in the same place, never two at once", async () => {
    expect(await line(showing())).toEqual(plain("Вместе: Борис"));
    const at = new Date(2026, 11, 28, 14, 32).getTime();
    vi.spyOn(Date, "now").mockReturnValue(at + 1000);
    const saved = { revision: 6, at, by: "Борис" };
    expect(await line(showing({ saved, variants: 2 }))).toEqual(plain("Записано: Борис, 14:32"));
    vi.restoreAllMocks();
    expect(await line(showing({ variants: 2 }))).toEqual({ ...plain(null), presses: ["Выбрать: 2"] });
    const refused = await line({ ...showing(), refused: "private" });
    expect(refused).toEqual({ ...plain("Не вставлено"), why: "Личное в общий текст не попадает." });
    // the last one has gone out: nobody to name
    const people = [{ uid: "a", name: "Анна", n: 1, color: 0 }] as SharedText["people"];
    expect(await line(showing({ people }))).toEqual(plain(null));
  });

  it("the choice goes to the first doubled passage as it stands at the press", async () => {
    const read = vi.fn(() => null);
    const of = together({ ...showing({ variants: 2, variantAt: () => 12 }), typed: { current: read } });
    await renderWithApp(<Line of={of} />);
    await userEvent.click(await screen.findByRole("button", { name: "Выбрать: 2" }));
    expect(read).toHaveBeenCalledWith(12);
  });

  it("on the way in: whom it waits for, who said yes, who said no; an ended room says nothing itself", async () => {
    expect(await line({ waiting: true, asked: "Борис" })).toEqual(plain("Ждём ответа: Борис"));
    expect(await line({ waiting: true })).toEqual(plain("Ждём ответа"));
    expect(await line({ apart: "Борис" })).toEqual(plain("Борис пишет отдельно"));
    const shared = room({ state: "joining", people: [] });
    expect(await line({ shared, agreed: "Борис" })).toEqual(plain("Вместе: Борис"));
    expect(await line({ shared })).toEqual(plain(null));
    expect(await line(showing({ state: "closed", ended: "closed" }))).toEqual(plain(null));
  });
});

const stream = liveStream as unknown as { handle: (event: string, data: string) => void };
const edits = (people: Record<string, unknown>[]) =>
  act(() =>
    stream.handle(
      "hello",
      JSON.stringify({
        crystal: "said",
        live: true,
        open: true,
        you: { uid: "me", name: "Я" },
        editing: [{ record: "r", people }],
      }),
    ),
  );

function Who({ editing = false, place }: { editing?: boolean; place?: string }) {
  return <p>{useEditedBy("said", "atm:r", editing, place) ?? "никто"}</p>;
}

describe("who edits a cloud record now", () => {
  afterEach(() => edits([]));
  const since = "2026-12-28T14:05:00Z";

  it("in reading, in the open editor, and in the cloud crystal of an own record", async () => {
    edits([{ uid: "b", name: "Борис", since }]);
    const reading = await renderWithApp(<Who />);
    expect(await screen.findByText("Борис правит")).toBeInTheDocument();
    reading.unmount();
    const writing = await renderWithApp(<Who editing />);
    expect(await screen.findByText("Борис тоже правит")).toBeInTheDocument();
    writing.unmount();
    await renderWithApp(<Who place="Стройка" />);
    expect(await screen.findByText("Борис правит в кристалле «Стройка»")).toBeInTheDocument();
  });

  it("my own other computer is named by its name", async () => {
    edits([{ uid: "me", name: "Я", since, device: "Ноутбук" }]);
    await renderWithApp(<Who />);
    expect(await screen.findByText("Вы на другом компьютере: Ноутбук")).toBeInTheDocument();
  });
});
