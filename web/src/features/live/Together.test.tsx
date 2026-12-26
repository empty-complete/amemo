// The line of «Вместе» (spec «Сейчас», «Общий редактор», «Доступ кончился»): each state in its words.
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "../../test/render";
import type { SharedText } from "./collab";
import { type Together, TogetherBar } from "./Together";

function together(over: Partial<Together> = {}): Together {
  return {
    shared: null,
    tick: 0,
    question: null,
    waiting: false,
    apart: null,
    ask: null,
    answer: vi.fn(),
    save: vi.fn(),
    leave: vi.fn(),
    refused: null,
    unsaved: null,
    goOn: vi.fn(),
    drop: vi.fn(),
    ...over,
  };
}

const room = (over: Partial<SharedText>) =>
  ({
    state: "open",
    people: [
      { uid: "a", name: "Анна", n: 1, color: 0 },
      { uid: "b", name: "Борис", n: 2, color: 1 },
    ],
    you: 1,
    left: [],
    ended: null,
    text: { toString: () => "текст" },
    ...over,
  }) as unknown as SharedText;

describe("TogetherBar", async () => {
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

  it("a question: «Анна: вместе?» with «Вместе» and «Нет»", async () => {
    const answer = vi.fn();
    await renderWithApp(
      <TogetherBar together={together({ question: { conn: "c", name: "Анна" }, answer })} />,
    );
    expect(await screen.findByText("Анна: вместе?")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Нет" }));
    expect(answer).toHaveBeenCalledWith(false);
  });

  it("waiting and the refusal", async () => {
    await renderWithApp(<TogetherBar together={together({ waiting: true })} />);
    expect(await screen.findByText("Ждём ответа")).toBeTruthy();
    await renderWithApp(<TogetherBar together={together({ apart: "Борис" })} />);
    expect(await screen.findByText("Борис пишет отдельно")).toBeTruthy();
  });

  it("in the room: the others by name; offline: the text is safe; places left out", async () => {
    await renderWithApp(<TogetherBar together={together({ shared: room({}) })} />);
    expect(await screen.findByText("Борис")).toBeTruthy();
    await renderWithApp(<TogetherBar together={together({ shared: room({ state: "offline" }) })} />);
    expect(await screen.findByText("Нет связи, текст у вас")).toBeTruthy();
    await renderWithApp(
      <TogetherBar together={together({ shared: room({ left: [{ field: "label" }] }) })} />,
    );
    expect(await screen.findByText("Не вошло: 1")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Показать" }));
    expect(await screen.findByText("label")).toBeTruthy();
  });

  it("the end of access keeps the text: copy or download", async () => {
    await renderWithApp(
      <TogetherBar together={together({ shared: room({ state: "closed", ended: "read_only" }) })} />,
    );
    expect(await screen.findByText("Теперь только чтение, текст здесь")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Скопировать" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Скачать" })).toBeTruthy();
  });

  it("an unsaved shared text: «Продолжить», and «Удалить» asks first", async () => {
    const goOn = vi.fn();
    const drop = vi.fn();
    await renderWithApp(
      <TogetherBar together={together({ unsaved: { ref: "r", payload: {} }, goOn, drop })} />,
    );
    expect(await screen.findByText("Есть незаписанный текст")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Удалить" }));
    expect(drop).not.toHaveBeenCalled();
    expect(await screen.findByText("Удалить текст?")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Оставить" }));
    fireEvent.click(await screen.findByRole("button", { name: "Продолжить" }));
    expect(goOn).toHaveBeenCalled();
  });
});
