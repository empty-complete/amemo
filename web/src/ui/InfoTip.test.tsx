import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { holdLeaving } from "../test/leaving";
import { InfoTip, Sign } from "./InfoTip";
import { Why } from "./Why";

afterEach(() => vi.restoreAllMocks());

test("a closed tip stays while it fades out and takes no room after that", async () => {
  const leave = holdLeaving();
  const user = userEvent.setup();
  render(<InfoTip>Пояснение</InfoTip>);
  const button = screen.getByRole("button", { name: "Подсказка" });
  const bubble = screen.getByRole("tooltip");
  expect(bubble).not.toHaveAttribute("data-exiting");
  await user.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  await user.keyboard("{Escape}");
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(bubble).toHaveAttribute("data-exiting");
  await leave.done();
  expect(bubble).not.toHaveAttribute("data-exiting");
});

test("a mark inside of a row opens its words and not the row", async () => {
  const user = userEvent.setup();
  const row = vi.fn();
  render(
    <button type="button" onClick={row}>
      Обогрев
      <InfoTip inside tone="warning">
        Служба не ответила
      </InfoTip>
    </button>,
  );
  // no button of its own, and nothing of it in the name of the row
  expect(screen.getByRole("button")).toHaveAccessibleName("Обогрев");
  const tip = screen.getByText("Служба не ответила").parentElement as HTMLElement;
  const mark = tip.querySelector(".infotip__btn") as HTMLElement;
  await user.click(mark);
  await user.unhover(mark);
  expect(tip).toHaveAttribute("data-open");
  expect(row).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  expect(tip).not.toHaveAttribute("data-open");
});

test("the mark at the words of a state is called by its sentences, and heard once", async () => {
  render(<Why warn words="Здесь больше нельзя писать" text={"Доступ закрыт.\nВаш текст не пропал."} />);
  const mark = screen.getByRole("button", { name: "Доступ закрыт. Ваш текст не пропал." });
  expect(mark).not.toHaveAccessibleDescription();
  await userEvent.setup().click(mark);
  expect(mark.closest(".infotip")).toHaveAttribute("data-open");
  expect(mark.closest(".infotip")).toHaveAttribute("data-tone", "warning");
});

test("a tip that would lie on the buttons of its window opens above", async () => {
  const user = userEvent.setup();
  render(
    <div className="modal">
      <InfoTip>Пояснение</InfoTip>
      <div className="modal__foot" />
    </div>,
  );
  const places = { infotip: new DOMRect(40, 200, 28, 28), infotip__text: new DOMRect(40, 234, 200, 60) };
  let foot = 250;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.className === "modal__foot") return new DOMRect(0, foot, 400, 40);
    return places[this.className as keyof typeof places] ?? new DOMRect(0, 0, 400, 400);
  });
  const button = screen.getByRole("button", { name: "Подсказка" });
  await user.click(button);
  expect(button.parentElement).toHaveAttribute("data-place", "above");
  // nothing under it: the usual place
  await user.keyboard("{Escape}");
  foot = 320;
  await user.click(button);
  expect(button.parentElement).toHaveAttribute("data-place", "below");
});

test("why something failed opens below the button that stands under the red words", async () => {
  const user = userEvent.setup();
  let button = new DOMRect(16, 232, 350, 44);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.className === "infotip") return new DOMRect(16, 200, 28, 28);
    if (this.className === "infotip__text") return new DOMRect(16, 234, 200, 60);
    return this.className === "button" ? button : new DOMRect(0, 0, 400, 800);
  });
  render(
    <div className="setitem">
      <InfoTip tone="error">Служба не ответила</InfoTip>
      <button type="button" className="button">
        Повторить
      </button>
    </div>,
  );
  const sign = screen.getByRole("button", { name: "Ошибка" });
  await user.click(sign);
  expect(screen.getByRole("tooltip")).toHaveStyle({ top: "82px" });
  // a wide row has it beside the words: the usual place
  await user.keyboard("{Escape}");
  button = new DOMRect(400, 190, 168, 32);
  await user.click(sign);
  expect(screen.getByRole("tooltip").style.top).toBe("");
});

test("a warning clears its button and flips above at the bottom of the scrolling page", async () => {
  render(
    <div className="settings__row" style={{ overflowY: "auto" }}>
      <InfoTip tone="warning">Проверить</InfoTip>
      <button type="button" className="button">
        Открыть
      </button>
    </div>,
  );
  const sign = screen.getByRole("button", { name: "Внимание" });
  const row = sign.closest(".settings__row") as HTMLElement;
  let height = 400;
  Object.defineProperty(row, "clientHeight", { get: () => height });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.className === "infotip") return new DOMRect(16, 200, 28, 28);
    if (this.className === "infotip__text") return new DOMRect(16, 234, 200, 60);
    return this.className === "button" ? new DOMRect(16, 232, 350, 44) : new DOMRect(0, 0, 400, height);
  });
  const user = userEvent.setup();
  await user.click(sign);
  expect(screen.getByRole("tooltip")).toHaveStyle({ top: "82px" });
  await user.keyboard("{Escape}");
  height = 300;
  await user.click(sign);
  expect(sign.parentElement).toHaveAttribute("data-place", "above");
  expect(screen.getByRole("tooltip").style.top).toBe("");
});

test("a hint, a warning and a fault are three signs with three names, and no letter in the text", () => {
  const { container } = render(
    <>
      <InfoTip>Пояснение</InfoTip>
      <InfoTip tone="warning">Доля примерная</InfoTip>
      <InfoTip tone="error">Служба не ответила</InfoTip>
      <Sign />
    </>,
  );
  const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
  expect(names).toEqual(["Подсказка", "Внимание", "Ошибка"]);
  const signs = [...container.querySelectorAll<HTMLElement>(".roundsign")];
  expect(signs.map((s) => s.dataset.tone)).toEqual(["info", "warning", "error", "error"]);
  expect(signs.every((s) => s.textContent === "" && s.getAttribute("aria-hidden") === "true")).toBe(true);
});

test("the words of a hint keep their lines, and its heading is bold", () => {
  render(<InfoTip>{"**Доля примерная.**\nАккаунтом пользуются и другие."}</InfoTip>);
  const bubble = screen.getByRole("tooltip");
  expect(bubble.querySelector("b")).toHaveTextContent("Доля примерная.");
  expect(bubble.querySelectorAll(".infotip__line")).toHaveLength(2);
  expect(screen.getByRole("button")).toHaveAccessibleDescription(
    "Доля примерная. Аккаунтом пользуются и другие.",
  );
});

test("the pointer has to rest on the mark, and scrolling takes the words away", async () => {
  const user = userEvent.setup();
  render(<InfoTip>Пояснение</InfoTip>);
  const button = screen.getByRole("button");
  await user.hover(button);
  expect(button).toHaveAttribute("aria-expanded", "false");
  await waitFor(() => expect(button).toHaveAttribute("aria-expanded", "true"));
  fireEvent.scroll(document);
  expect(button).toHaveAttribute("aria-expanded", "false");
});
