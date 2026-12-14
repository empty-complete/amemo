// Откаты полного вида: ошибка шейдера, потеря контекста, холст занят — везде упрощённый вид того же размера,
// соседнее содержимое панели на месте.
import { render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { CatalystCrystal } from "./CatalystCrystal";
import { resetWebGL2Probe } from "./effects";
import { acquire } from "./glass/renderer";

const mode = vi.hoisted(() => ({ value: "ok" as "ok" | "throw" | "lost" }));

vi.mock("./glass/CrystalGlass", () => ({
  default: function FakeGlass({ onFail }: { onFail: () => void }) {
    useEffect(() => {
      if (mode.value === "lost") onFail();
    }, [onFail]);
    if (mode.value === "throw") throw new Error("crystal: shader: 0:1 syntax error");
    return <span className="cr__glass-host" data-testid="glass" />;
  },
}));

beforeEach(() => {
  resetWebGL2Probe(true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  resetWebGL2Probe();
  vi.restoreAllMocks();
});

function Panel() {
  return (
    <section>
      <CatalystCrystal state="idle" size={128} />
      <p>Чат Каталиста</p>
    </section>
  );
}

test("WebGL2 есть — большой кристалл грузит полный вид", async () => {
  mode.value = "ok";
  render(<Panel />);
  expect(await screen.findByTestId("glass")).toBeInTheDocument();
  expect(screen.getByRole("img")).toHaveAttribute("data-view", "full");
});

test("ошибка шейдера не ломает панель: упрощённый вид того же размера", async () => {
  mode.value = "throw";
  const { container } = render(<Panel />);
  await waitFor(() => expect(screen.getByRole("img")).toHaveAttribute("data-view", "simple"));
  expect(container.querySelector(".cr svg.cr__svg")).not.toBeNull();
  expect(screen.getByRole("img").style.getPropertyValue("--cr-size")).toBe("128px");
  expect(screen.getByText("Чат Каталиста")).toBeInTheDocument();
});

test("потеря контекста — упрощённый вид", async () => {
  mode.value = "lost";
  const { container } = render(<Panel />);
  await waitFor(() => expect(screen.getByRole("img")).toHaveAttribute("data-view", "simple"));
  expect(container.querySelector("[data-testid=glass]")).toBeNull();
});

test("малые размеры никогда не берут холст", () => {
  mode.value = "ok";
  render(<CatalystCrystal state="thinking" size={32} />);
  expect(screen.getByRole("img")).toHaveAttribute("data-view", "simple");
});

test("без WebGL2 холст не занимается", () => {
  const host = document.createElement("span");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  expect(acquire(host, 128, () => {})).toBeNull();
  expect(host.querySelector("canvas")).toBeNull();
});
