// The line of «Вместе» (spec «Сейчас», «Общий редактор», «Доступ кончился»): each state in its words.
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "../../test/render";
import type { SharedText } from "./collab";
import { QuestionBar, type Together, TogetherBar, UnsavedBar } from "./Together";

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
    ownText: vi.fn(() => null),
    dropCopy: vi.fn(),
    refused: null,
    unsaved: null,
    goOn: vi.fn(),
    drop: vi.fn(),
    ...over,
  };
}

const kept = { ref: "r", room: "R", key: "K", state: "", payload: {} };

const room = (over: Partial<SharedText>) =>
  ({
    state: "open",
    people: [
      { uid: "a", name: "Анна", n: 1, color: 0 },
      { uid: "b", name: "Борис", n: 2, color: 1 },
    ],
    you: 1,
    left: [],
    aside: {},
    fields: {},
    news: null,
    variants: 0,
    saved: null,
    opened: true,
    choose: vi.fn(async () => true),
    ended: null,
    text: { toString: () => "текст" },
    ...over,
  }) as unknown as SharedText;

describe("TogetherBar", () => {
  it("nothing without a server that offers it", async () => {
    await renderWithApp(<TogetherBar together={together()} />);
    expect(document.querySelector(".together")).toBeNull();
  });

  it("asks: «Вместе»", async () => {
    const ask = vi.fn();
    await renderWithApp(<TogetherBar together={together({ ask })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Вместе" }));
    expect(ask).toHaveBeenCalled();
  });

  it("a question of two: «Анна, Борис: вместе?» with «Вместе» and «Нет», in the foot of the editor alone", async () => {
    const answer = vi.fn();
    const asked = together({ question: "Анна, Борис", answer });
    const { unmount } = await renderWithApp(<QuestionBar together={asked} />);
    expect(await screen.findByText("Анна, Борис: вместе?")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Нет" }));
    expect(answer).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Вместе" }));
    expect(answer).toHaveBeenLastCalledWith(true);
    unmount();
    await renderWithApp(<TogetherBar together={asked} />);
    expect(screen.queryByText("Анна, Борис: вместе?")).toBeNull();
  });

  it("a left text or the end of access comes before a question", async () => {
    const { unmount } = await renderWithApp(
      <QuestionBar together={together({ question: "Анна", unsaved: kept })} />,
    );
    expect(document.querySelector(".together")).toBeNull();
    unmount();
    const shared = room({ state: "closed", ended: "closed" });
    await renderWithApp(<QuestionBar together={together({ question: "Анна", shared })} />);
    expect(document.querySelector(".together")).toBeNull();
  });

  it("nobody edits any more: it says so, without the button", async () => {
    await renderWithApp(<TogetherBar together={together({ failed: "nobody" })} />);
    expect(await screen.findByText("Сейчас эту запись больше никто не правит")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("waiting and the refusal", async () => {
    await renderWithApp(<TogetherBar together={together({ waiting: true })} />);
    expect(await screen.findByText("Ждём ответа")).toBeTruthy();
    await renderWithApp(<TogetherBar together={together({ apart: "Борис" })} />);
    expect(await screen.findByText("Борис пишет отдельно")).toBeTruthy();
  });

  it("in the room: who edits, by name; offline: the text is safe; places left out", async () => {
    const { unmount } = await renderWithApp(<TogetherBar together={together({ shared: room({}) })} />);
    expect(await screen.findByText("Борис правит")).toBeTruthy();
    // the face has the colour of that person's cursor
    expect(screen.getByText("Б")).toHaveStyle({ backgroundColor: "#c2410c" });
    unmount();
    const people = [
      { uid: "a", name: "Анна", n: 1, color: 0 },
      { uid: "b", name: "Борис", n: 2, color: 1 },
      { uid: "c", name: null, n: 3, color: 2 },
    ];
    await renderWithApp(<TogetherBar together={together({ shared: room({ people }) })} />);
    expect(await screen.findByText("Борис, Кто-то правят")).toBeTruthy();
    const offline = await renderWithApp(
      <TogetherBar together={together({ shared: room({ state: "offline" }) })} />,
    );
    expect(await screen.findByText("Нет связи, текст у вас")).toBeTruthy();
    expect(offline.container.querySelector(".face")).toBeNull(); // the line names nobody
    await renderWithApp(
      <TogetherBar together={together({ shared: room({ left: [{ field: "label" }] }) })} />,
    );
    expect(await screen.findByText("Не вошло: 1")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Показать" }));
    expect(await screen.findByText("Заголовок")).toBeTruthy();
  });

  it("«Не вошло»: the value now is marked, a press on a row acts at once (spec-28 live-2)", async () => {
    const shared = room({
      fields: { label: { ru: "Общее" } },
      left: [{ field: "label", revision: 6, by: "b", name: "Борис", value: { ru: "Борино" } }],
    });
    await renderWithApp(<TogetherBar together={together({ shared })} />);
    const show = await screen.findByRole("button", { name: "Показать" });
    expect(screen.queryByText("Борино")).toBeNull();
    fireEvent.click(show);
    expect(screen.getByRole("radiogroup", { name: "Выберите: заголовок" })).toBeTruthy();
    expect(screen.getByRole("radio", { checked: true })).toBe(screen.getByRole("radio", { name: /Общее/ }));
    fireEvent.click(screen.getByRole("radio", { name: /^Борино\s*Борис$/ }));
    expect(shared.choose).toHaveBeenLastCalledWith("label", { ru: "Борино" });
    // the marked one can be pressed too: the value stays, and the field leaves the list
    fireEvent.click(screen.getByRole("radio", { name: /^Общее\s*Сейчас$/ }));
    expect(shared.choose).toHaveBeenLastCalledWith("label", { ru: "Общее" });
    expect(shared.choose).toHaveBeenCalledTimes(2);
  });

  it("an own value that gave way is shown at once, as «Моё» (spec-28 live-2)", async () => {
    const shared = room({ fields: { label: { ru: "Борино" } }, aside: { label: { ru: "Аннино" } } });
    await renderWithApp(<TogetherBar together={together({ shared })} />);
    expect(await screen.findByText("Не вошло: 1")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^Борино\s*Сейчас$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Аннино\s*Моё$/ }));
    expect(shared.choose).toHaveBeenCalledWith("label", { ru: "Аннино" });
  });

  it("«Не вошло» out of the room: the values are there to read, none can be pressed", async () => {
    const shared = room({ state: "offline", fields: {}, aside: { label: { ru: "Аннино" } } });
    await renderWithApp(<TogetherBar together={together({ shared })} />);
    expect(await screen.findByRole("radio", { name: /^—\s*Сейчас$/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /^Аннино\s*Моё$/ })).toBeDisabled();
    expect(screen.queryByText(/^Выберите/)).toBeNull(); // there is nothing to press
  });

  it("a server that names the field alone: the version it stands in, no values", async () => {
    const shared = room({ left: [{ field: "label", revision: 6 }] });
    await renderWithApp(<TogetherBar together={together({ shared })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Показать" }));
    expect(screen.getByText(/^Заголовок · /)).toHaveTextContent("6");
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("says whose edit came from outside, and that the text was put together anew (spec-28 live-2)", async () => {
    const alone = { people: [{ uid: "a", name: "Анна", n: 1, color: 0 }] };
    const { unmount } = await renderWithApp(
      <TogetherBar together={together({ shared: room({ ...alone, news: { name: "Вера" } }) })} />,
    );
    expect(await screen.findByText("Новая правка: Вера")).toBeTruthy();
    unmount();
    await renderWithApp(<TogetherBar together={together({ shared: room({ ...alone, news: "rebuilt" }) })} />);
    expect(await screen.findByText("Текст собран заново")).toBeTruthy();
  });

  it("the end of access on the server page: copy or download, there is no own crystal", async () => {
    await renderWithApp(
      <TogetherBar together={together({ shared: room({ state: "closed", ended: "read_only" }) })} />,
    );
    expect(await screen.findByText("Теперь только чтение, текст у вас")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Скопировать", "Скачать"]);
  });

  it("the end of access on the own computer: one button, the rest under ⋯ (spec-28 live-6)", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const make = vi.fn();
    const own = { make, busy: false, note: <p>В вашем кристалле уже есть своя версия</p> };
    const shared = room({ state: "closed", ended: "closed" });
    await renderWithApp(<TogetherBar together={together({ shared })} own={own} />);
    await userEvent.click(await screen.findByRole("button", { name: "Сохранить своей версией" }));
    expect(make).toHaveBeenCalledTimes(1);
    expect(screen.getByText("В вашем кристалле уже есть своя версия")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Скопировать" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Ещё" }));
    expect(await screen.findByRole("menuitem", { name: "Скачать" })).toBeTruthy();
    await userEvent.click(screen.getByRole("menuitem", { name: "Скопировать" }));
    expect(await screen.findByText("Скопировано")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("текст");
  });

  it("the shared work ended for one who stays: «Дальше вы одни», the same button (spec-28 live-6)", async () => {
    const shared = room({ state: "closed", ended: "not_together" });
    const own = { make: vi.fn(), busy: false };
    await renderWithApp(<TogetherBar together={together({ shared })} own={own} />);
    expect(await screen.findByText(/^Дальше вы одни/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Сохранить своей версией" })).toBeTruthy();
  });

  it("an unsaved shared text: «Продолжить», and «Удалить» asks first", async () => {
    const goOn = vi.fn();
    const drop = vi.fn();
    await renderWithApp(<TogetherBar together={together({ unsaved: kept, goOn, drop })} />);
    expect(await screen.findByText("Есть незаписанный текст")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Удалить" }));
    expect(drop).not.toHaveBeenCalled();
    expect(await screen.findByText("Удалить текст?")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Оставить" }));
    fireEvent.click(await screen.findByRole("button", { name: "Продолжить" }));
    expect(goOn).toHaveBeenCalled();
  });

  it("a refused «Продолжить»: the reason, and «Скопировать» gives the text of the draft (read-10 live-asks-keys-2)", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const unsaved = { ...kept, payload: { body: { ru: "строка", en: "line" } }, slot: "ru" };
    await renderWithApp(<TogetherBar together={together({ unsaved, failed: "other_tab" })} />);
    expect(await screen.findByText("Есть незаписанный текст")).toBeTruthy();
    expect(screen.getByText("Открыто в другой вкладке")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Продолжить" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Скопировать" }));
    expect(writeText).toHaveBeenCalledWith("строка");
  });

  it("without the right to write: «Удалить» and «Скопировать», no «Продолжить»", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const unsaved = { ...kept, payload: { body: { ru: "строка" } }, slot: "ru" };
    await renderWithApp(<UnsavedBar together={together({ unsaved, goOn: null })} />);
    expect(await screen.findByText("Есть незаписанный текст")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Удалить" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Продолжить" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Скопировать" }));
    expect(writeText).toHaveBeenCalledWith("строка");
  });

  it("says whom it waits for, who said yes, and why «Вместе» did not open", async () => {
    const { unmount } = await renderWithApp(
      <TogetherBar together={together({ waiting: true, asked: "Анна" })} />,
    );
    expect(await screen.findByText("Ждём ответа: Анна")).toBeTruthy();
    unmount();
    const second = await renderWithApp(<TogetherBar together={together({ agreed: "Анна" })} />);
    expect(await screen.findByText("Анна: да")).toBeTruthy();
    second.unmount();
    const third = await renderWithApp(<TogetherBar together={together({ failed: "other_tab" })} />);
    expect(await screen.findByText("Открыто в другой вкладке")).toBeTruthy();
    third.unmount();
    await renderWithApp(<TogetherBar together={together({ failed: "full" })} />);
    expect(await screen.findByText("Мест нет")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Вместе" })).toBeNull();
  });

  it("while the room opens: who said yes, or nothing, never an empty line", async () => {
    const shared = room({ state: "joining", people: [] });
    const { unmount } = await renderWithApp(<TogetherBar together={together({ shared, agreed: "Анна" })} />);
    expect(await screen.findByText("Анна: да")).toBeTruthy();
    unmount();
    await renderWithApp(<TogetherBar together={together({ shared })} />);
    expect(document.querySelector(".together")).toBeNull();
  });

  it("a text a shared one cannot take: why, and «Вместе» again after it is mended", async () => {
    const { unmount } = await renderWithApp(
      <TogetherBar together={together({ failed: "private", ask: vi.fn() })} />,
    );
    expect(await screen.findByText("Личное сюда нельзя")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Вместе" })).toBeTruthy();
    unmount();
    await renderWithApp(<TogetherBar together={together({ failed: "too_long" })} />);
    expect(await screen.findByText("Текст слишком длинный")).toBeTruthy();
  });

  it("a refused «Вместе» keeps its button: asked again at once (read-10 live-asks-keys-1)", async () => {
    const ask = vi.fn();
    await renderWithApp(<TogetherBar together={together({ failed: "offline", ask })} />);
    expect(await screen.findByText("Нет связи, текст у вас")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Вместе" }));
    expect(ask).toHaveBeenCalled();
  });

  it("shows who saved and the places where both variants stand", async () => {
    const at = new Date(2026, 11, 27, 14, 32).getTime();
    vi.spyOn(Date, "now").mockReturnValue(at + 1000);
    await renderWithApp(
      <TogetherBar
        together={together({ shared: room({ saved: { revision: 6, at, by: "Борис" }, variants: 2 }) })}
      />,
    );
    expect(await screen.findByText(/^Записано: Борис, 14:32$/)).toBeTruthy();
    expect(screen.getByText("Два варианта: 2")).toBeTruthy();
    vi.restoreAllMocks();
  });
});
