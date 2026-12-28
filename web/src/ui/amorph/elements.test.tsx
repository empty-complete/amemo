import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { SelectionPill } from "./SelectionPill";
import { StateLayer } from "./StateLayer";

afterEach(() => vi.restoreAllMocks());

const press = (el: Element, x: number, y: number, type = "pointerdown") =>
  el.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }));

test("pressing starts a circle at the press point that covers the whole element", () => {
  render(
    <button type="button" className="host">
      Нажать
      <StateLayer />
    </button>,
  );
  const button = screen.getByRole("button", { name: "Нажать" });
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 50, 120, 40));
  press(button, 130, 60);
  const ripple = button.querySelector(".am-ripple") as HTMLElement;
  expect(ripple).not.toBeNull();
  expect(ripple.style.left).toBe("30px");
  expect(ripple.style.top).toBe("10px");
  // до дальнего угла (90, 30): диаметр 2·√(90²+30²)
  expect(Number.parseFloat(ripple.style.width)).toBeCloseTo(2 * Math.hypot(90, 30), 2);
  expect(ripple).not.toHaveAttribute("data-out");
  press(window as unknown as Element, 130, 60, "pointerup");
  expect(ripple).toHaveAttribute("data-out");
});

test("the state layer is decoration: hidden from screen readers, and a disabled element gets no circle", () => {
  render(
    <button type="button" aria-disabled="true">
      Нельзя
      <StateLayer />
    </button>,
  );
  const button = screen.getByRole("button", { name: "Нельзя" });
  expect(button.querySelector(".am-state")).toHaveAttribute("aria-hidden", "true");
  press(button, 5, 5);
  expect(button.querySelector(".am-ripple")).toBeNull();
});

function Tabs({ keys = ["a", "b"] }: { keys?: string[] }) {
  const [sel, setSel] = useState<string | null>("a");
  return (
    <div data-testid="box">
      <SelectionPill selected={sel} among={keys.join(" ")} />
      {keys.map((k) => (
        <button key={k} type="button" data-pill-key={k} onClick={() => setSel(k)}>
          {k}
        </button>
      ))}
      <button type="button" onClick={() => setSel(null)}>
        нет
      </button>
    </div>
  );
}

test("the selection pill sits under the selected item and moves to the next one", async () => {
  const user = userEvent.setup();
  const rects: Record<string, DOMRect> = {
    box: new DOMRect(10, 10, 400, 40),
    a: new DOMRect(14, 14, 60, 32),
    b: new DOMRect(80, 14, 90, 32),
  };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const k = this.dataset.testid ?? this.dataset.pillKey ?? "";
    return rects[k] ?? new DOMRect(0, 0, 0, 0);
  });
  const { container, rerender } = render(<Tabs />);
  const pill = container.querySelector(".am-pill") as HTMLElement;
  expect(pill.hidden).toBe(false);
  expect(pill.style.transform).toBe("translate(4px, 4px)");
  expect(pill.style.width).toBe("60px");
  // переход включается со следующего кадра: первое положение — без движения
  expect(pill).not.toHaveAttribute("data-ready");
  await act(() => new Promise((r) => requestAnimationFrame(() => r(null))));
  expect(pill).toHaveAttribute("data-ready");

  await user.click(screen.getByRole("button", { name: "b" }));
  expect(pill.style.transform).toBe("translate(70px, 4px)");
  expect(pill.style.width).toBe("90px");
  expect(pill.style.height).toBe("32px");
  expect(pill).toHaveAttribute("data-ready");

  // перед ним встал новый пункт: капсула сразу под своим, без движения
  rects.b = new DOMRect(150.4, 14, 90, 32);
  rerender(<Tabs keys={["a", "c", "b"]} />);
  expect(pill.style.transform).toBe("translate(140px, 4px)");
  expect(pill).not.toHaveAttribute("data-ready");

  await user.click(screen.getByRole("button", { name: "нет" }));
  expect(pill.hidden).toBe(true);
  expect(pill).toHaveAttribute("aria-hidden", "true");
});
