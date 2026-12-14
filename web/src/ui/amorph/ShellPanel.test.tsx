import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { ShellEngine } from "./engine";
import { fakeEngine } from "./fakeEngine";
import { ShellLayer } from "./Shell";
import { ShellPanel } from "./ShellPanel";

// jsdom не раскладывает страницу: окно оболочки — 1440×900, остальное — нули
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("am-shell") ? new DOMRect(0, 0, 1440, 900) : new DOMRect(0, 0, 0, 0);
  });
});
afterEach(() => vi.restoreAllMocks());

/** clip-path так, как его хранит стиль (jsdom сокращает одинаковые отступы). */
const clip = (v: string) => {
  const d = document.createElement("div");
  d.style.clipPath = v;
  return d.style.clipPath;
};

const bodyOf = (region: HTMLElement) => region.querySelector(".am-panel__body") as HTMLElement;

function reducedMotion(on: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: on && query.includes("reduce"),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
}

function Harness({ engine, autofocus = true }: { engine: ShellEngine; autofocus?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <ShellLayer engine={engine}>
      <button type="button" onClick={() => setOpen((o) => !o)}>
        Открыть
      </button>
      <ShellPanel
        open={open}
        onClose={() => setOpen(false)}
        edge="right"
        offset={180}
        length={420}
        depth={380}
        label="Каталист"
      >
        <p>Текст панели</p>
        <button type="button" data-autofocus={autofocus || undefined}>
          Внутри
        </button>
      </ShellPanel>
    </ShellLayer>
  );
}

test("a panel is a named region: opening moves focus in, Esc closes it and focus goes back to the opener", async () => {
  const user = userEvent.setup();
  const { engine, advance, pending } = fakeEngine();
  render(<Harness engine={engine} />);
  expect(screen.queryByRole("region", { name: "Каталист" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Открыть" }));
  const region = screen.getByRole("region", { name: "Каталист" });
  expect(screen.getByRole("button", { name: "Внутри" })).toHaveFocus();
  act(() => {
    while (pending()) advance(16);
  });
  expect(region.style.clipPath).toBe(clip("inset(0px 0px 0px 0px round 24px 0px 0px 24px)"));
  expect(region.style.left).toBe(`${1430 - 380}px`);
  expect(bodyOf(region).style.opacity).toBe("1");

  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "Открыть" })).toHaveFocus();
  // пока закрывается — на месте, но недоступна
  expect(region).toHaveAttribute("inert");
  act(() => {
    while (pending()) advance(16);
  });
  expect(screen.queryByRole("region", { name: "Каталист" })).toBeNull();
});

test("without a marked element focus goes to the region itself", async () => {
  const user = userEvent.setup();
  const { engine } = fakeEngine();
  render(<Harness engine={engine} autofocus={false} />);
  await user.click(screen.getByRole("button", { name: "Открыть" }));
  expect(screen.getByRole("region", { name: "Каталист" })).toHaveFocus();
});

test("content scrolls inside the panel body, not the page", async () => {
  const user = userEvent.setup();
  const { engine } = fakeEngine();
  render(<Harness engine={engine} />);
  await user.click(screen.getByRole("button", { name: "Открыть" }));
  const body = screen.getByText("Текст панели").parentElement;
  expect(body).toHaveClass("am-panel__body");
});

test("reduced motion: the panel is at full size at once, only the content fades", async () => {
  reducedMotion(true);
  const user = userEvent.setup();
  const { engine, advance } = fakeEngine();
  render(<Harness engine={engine} />);
  await user.click(screen.getByRole("button", { name: "Открыть" }));
  const region = screen.getByRole("region", { name: "Каталист" });
  expect(region.style.clipPath).toBe(clip("inset(0px 0px 0px 0px round 24px 0px 0px 24px)"));
  expect(bodyOf(region).style.opacity).toBe("0");
  act(() => advance(75));
  expect(region.style.clipPath).toBe(clip("inset(0px 0px 0px 0px round 24px 0px 0px 24px)"));
  expect(Number(bodyOf(region).style.opacity)).toBeCloseTo(0.5, 2);
});

test("a frozen progress shows the panel mid-growth and does not take focus", () => {
  const { engine } = fakeEngine();
  render(
    <ShellLayer engine={engine}>
      <ShellPanel open edge="right" offset={180} length={420} depth={380} label="Образец" progress={0.5}>
        <button type="button" data-autofocus>
          Внутри
        </button>
      </ShellPanel>
    </ShellLayer>,
  );
  const region = screen.getByRole("region", { name: "Образец" });
  expect(region.style.clipPath).toBe(clip("inset(105px 0px 105px 190px round 24px 0px 0px 24px)"));
  expect(screen.getByRole("button", { name: "Внутри" })).not.toHaveFocus();
  // содержимое въезжает с краем: его левый верхний угол — у текущего угла панели
  expect(bodyOf(region).style.transform).toBe("translate(190px, 105px)");
});

test("the shape layer is hidden from screen readers and draws one path", () => {
  const { engine } = fakeEngine();
  const { container } = render(<ShellLayer engine={engine} />);
  const svg = container.querySelector("svg");
  expect(svg).toHaveAttribute("aria-hidden", "true");
  expect(svg?.querySelectorAll("path")).toHaveLength(1);
  expect(svg?.querySelector("path")?.getAttribute("d")).toMatch(/^M-1 -1H1441V901H-1ZM/);
});
