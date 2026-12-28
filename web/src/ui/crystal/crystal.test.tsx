import { act, render, screen } from "@testing-library/react";
import { changeLocale } from "../../app/i18n";
import { CatalystCrystal } from "./CatalystCrystal";
import { OUTLINE } from "./CrystalGlyph";
import { CrystalEnv } from "./effects";
import { BLINK_S, blinkEase, HOP_S, LOOKS, strokes, tierOf } from "./look";
import { crystalSignals } from "./signals";
import { CRYSTAL_STATES, crystalState, DONE_MS, nextChangeIn, SLEEP_AFTER_MS } from "./state";
import { HALF, turned } from "./turn";
import { inputFromActivity } from "./useCatalystCrystalState";

afterEach(() => {
  crystalSignals.reset();
});

describe("рисунок", () => {
  test("контур и глаза владельца: поле 128, круглые концы, цвет текста, без заливки", () => {
    const { container } = render(<CatalystCrystal state="idle" size={128} />);
    const svg = container.querySelector("svg.cr__svg");
    expect(svg).toHaveAttribute("viewBox", "0 0 128 128");
    expect(svg).toHaveAttribute("fill", "none");
    expect(svg).toHaveAttribute("stroke", "currentColor");
    expect(svg).toHaveAttribute("stroke-linecap", "round");
    expect(svg).toHaveAttribute("stroke-linejoin", "round");
    expect(container.querySelector(".cr__edges")).toHaveAttribute("d", OUTLINE);
    expect(container.querySelector(".cr__inner")?.getAttribute("d")).toContain("M64 11 91 80 64 118 37 80 Z");
    expect(container.querySelector(".cr__eye--l")).toHaveAttribute("d", "M58 60 V66");
    expect(container.querySelector(".cr__eye--r")).toHaveAttribute("d", "M70 60 V66");
    // ни градиентов, ни заливок, ни свечения
    expect(
      container.querySelectorAll("linearGradient, radialGradient, polygon, ellipse, canvas"),
    ).toHaveLength(0);
  });

  test("толщина линий по нарисованному размеру, как в файле; в строке состояния — как у соседних значков", () => {
    expect(strokes(128)).toEqual({ edges: 2, eyes: 4.5 });
    expect(strokes(48)).toEqual({ edges: 3, eyes: 5.5 });
    expect(strokes(32)).toEqual({ edges: 4, eyes: 6 });
    // 1,6 px при 16 px — как у значков рядом
    expect(strokes(16).edges).toBeCloseTo(12.8);
  });

  test("меньше 24 px — только внешний контур и глаза", () => {
    const { container } = render(
      <>
        <CatalystCrystal state="idle" size={16} />
        <CatalystCrystal state="idle" size={32} />
      </>,
    );
    const [flat, full] = [...container.querySelectorAll<HTMLElement>(".cr")];
    expect(tierOf(20)).toBe("flat");
    expect(flat?.querySelector(".cr__edges")).toHaveAttribute("d", OUTLINE);
    expect(flat).not.toHaveAttribute("data-turned");
    expect(flat?.querySelectorAll(".cr__eye")).toHaveLength(2);
    expect(full).toHaveAttribute("data-tier", "full");
  });
});

describe("состояния", () => {
  const now = 1_000_000;
  const on = { connected: true };
  test.each([
    [{ ...on, attention: true, dictating: true, error: true }, "attention"],
    [{ ...on, dictating: true, error: true, running: true }, "listening"],
    [{ ...on, error: true, running: true }, "error"],
    [{ connected: false, running: true }, "sleeping"],
    [{ ...on, streaming: true, running: true }, "answering"],
    [{ ...on, running: true, doneAt: now }, "thinking"],
    [{ ...on, doneAt: now - 100, lastActivityAt: now - SLEEP_AFTER_MS }, "done"],
    [{ ...on, lastActivityAt: now - SLEEP_AFTER_MS }, "sleeping"],
    [{ ...on, lastActivityAt: now - 1000 }, "idle"],
  ] as const)("%o → %s", (input, state) => {
    expect(crystalState(input, now)).toBe(state);
  });

  test("«готово» держится 1,2 с, потом покой; покой через 10 минут — сон", () => {
    const input = { connected: true, doneAt: now, lastActivityAt: now };
    expect(crystalState(input, now + DONE_MS - 1)).toBe("done");
    expect(crystalState(input, now + DONE_MS)).toBe("idle");
    expect(nextChangeIn(input, now + 200)).toBe(DONE_MS - 200);
    expect(nextChangeIn(input, now + DONE_MS)).toBe(SLEEP_AFTER_MS - DONE_MS);
    expect(nextChangeIn({ connected: true, running: true }, now)).toBeNull();
  });

  test("входы из данных службы: работа, сбой, нет связи, не подключён", () => {
    expect(inputFromActivity({ keeper: true, activity: "searching" })).toEqual({
      connected: true,
      error: false,
      running: true,
      streaming: false,
      attention: false,
    });
    expect(inputFromActivity({ keeper: true, activity: "reading" }).running).toBe(true);
    expect(inputFromActivity({ keeper: true, activity: "background_error" }).error).toBe(true);
    expect(inputFromActivity({ keeper: true, offline: true }).error).toBe(true);
    expect(inputFromActivity({ keeper: false }).connected).toBe(false);
    expect(inputFromActivity({ keeper: true, sending: true }).running).toBe(true);
  });

  test("ничто не мигает чаще трёх раз в секунду; моргание — раз в 5–7 с", () => {
    for (const look of Object.values(LOOKS)) {
      for (const period of [look.blink, look.glance, look.turn, look.nod, look.pulse, look.breathe])
        if (period) expect(1 / period).toBeLessThan(3);
      if (look.blink) {
        expect(look.blink).toBeGreaterThanOrEqual(5);
        expect(look.blink).toBeLessThanOrEqual(7);
      }
    }
    // одно моргание короче трети секунды, и именно эту длину crystal.css получает долей периода
    expect(BLINK_S).toBeLessThan(1 / 3);
    // linear(): открыт до 1 − BLINK_S/период, закрыт в середине моргания, открыт к концу периода
    const ease = blinkEase(LOOKS.idle.blink);
    const share = BLINK_S / LOOKS.idle.blink;
    expect(ease).toBe(
      `linear(0 0%, 0 ${+((1 - share) * 100).toFixed(3)}%, 1 ${+((1 - share / 2) * 100).toFixed(3)}%, 0 100%)`,
    );
    expect(1 / HOP_S).toBeLessThan(3);
  });

  test("моргание в стиле — по длине из look.ts", () => {
    render(<CatalystCrystal state="idle" size={32} />);
    const img = screen.getByRole("img");
    expect(img.style.getPropertyValue("--cr-blink")).toBe(`${LOOKS.idle.blink}s`);
    expect(img.style.getPropertyValue("--cr-blink-ease")).toBe(blinkEase(LOOKS.idle.blink));
  });

  test("каждое из восьми состояний узнаётся и стоя: глазами, наклоном, поворотом или яркостью", () => {
    // только то, что нарисовано без движения
    const poses = Object.values(LOOKS).map((l) => `${l.eyes}|${l.tilt}|${l.angle}|${l.dim}`);
    expect(new Set(poses).size).toBe(8);
    expect(LOOKS.sleeping.eyes).toBe("closed");
    expect(LOOKS.error.eyes).toBe("slant");
    expect(LOOKS.error.float).toBe(0);
    expect(LOOKS.attention.eyes).toBe("wide");
    expect(LOOKS.thinking).toMatchObject({ eyes: "open", glance: 0 });
    expect(LOOKS.thinking.angle).toBeGreaterThan(0);
    expect(LOOKS.answering.eyes).toBe("low");
    expect(LOOKS.done.eyes).toBe("happy");
    expect(LOOKS.listening.tilt).toBeLessThan(0);
  });

  test("«готово» — довольные глаза-дуги", () => {
    const { container } = render(<CatalystCrystal state="done" size={128} />);
    expect(container.querySelector(".cr__eye--l")?.getAttribute("d")).toMatch(/Q/);
  });
});

describe("поворот", () => {
  const points = (d: string) => d.match(/[\d.]+ [\d.]+/g) ?? [];

  test("в покое и через половину оборота — рисунок владельца", () => {
    expect(turned(0).outline).toBe(OUTLINE);
    expect(turned(HALF)).toEqual(turned(0));
    expect(new Set(points(turned(0).inner))).toEqual(
      new Set(["64 11", "37 80", "64 118", "91 80", "21 77", "107 77"]),
    );
  });

  test("поворачиваются грани: вершина, низ и глаза стоят", () => {
    const { container } = render(
      <CrystalEnv.Provider value={{ motion: "off" }}>
        <CatalystCrystal state="thinking" size={128} />
      </CrystalEnv.Provider>,
    );
    const outline = container.querySelector(".cr__edges")?.getAttribute("d") ?? "";
    expect(outline).toBe(turned(LOOKS.thinking.angle).outline);
    expect(outline).not.toBe(OUTLINE);
    expect(points(outline)).toEqual(expect.arrayContaining(["64 11", "64 118"]));
    expect(container.querySelector(".cr__eye--l")).toHaveAttribute("d", "M58 60 V66");
  });

  test("живой «думает» пишет кадры в линии, а перестав — возвращается в позу покоя", () => {
    const frames: FrameRequestCallback[] = [];
    const ask = vi.spyOn(window, "requestAnimationFrame").mockImplementation((f) => frames.push(f));
    const drop = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => frames.splice(0));
    const run = (now: number) => {
      for (const f of frames.splice(0)) f(now);
    };
    try {
      const view = (state: "thinking" | "idle") => (
        <CrystalEnv.Provider value={{ motion: "all" }}>
          <CatalystCrystal state={state} size={128} />
        </CrystalEnv.Provider>
      );
      const { container, rerender } = render(view("thinking"));
      const line = () => container.querySelector(".cr__edges")?.getAttribute("d");
      run(1000);
      run(1040);
      run(1080);
      expect(line()).not.toBe(OUTLINE);
      rerender(view("idle"));
      run(1100);
      run(3000);
      expect(line()).toBe(OUTLINE);
      expect(frames).toHaveLength(0);
    } finally {
      ask.mockRestore();
      drop.mockRestore();
    }
  });
});

describe("кристалл", () => {
  test.each(CRYSTAL_STATES)("состояние %s сказано словами: для чтения с экрана и в подсказке", (state) => {
    render(<CatalystCrystal state={state} size={32} />);
    const img = screen.getByRole("img");
    expect(img.getAttribute("aria-label")).toMatch(/^Каталист: \S/);
    expect(img).toHaveAttribute("data-tip", img.getAttribute("aria-label"));
    expect(img).toHaveAttribute("data-state", state);
  });

  test("по-английски — Catalyst", async () => {
    await act(() => changeLocale("en"));
    render(<CatalystCrystal state="thinking" size={20} />);
    expect(screen.getByRole("img", { name: "Catalyst: thinking" })).toBeInTheDocument();
    await act(() => changeLocale("ru"));
  });

  test("«выключены» — без движения, поза и слова на месте", () => {
    render(
      <CrystalEnv.Provider value={{ motion: "off" }}>
        <CatalystCrystal state="attention" size={32} />
      </CrystalEnv.Provider>,
    );
    const img = screen.getByRole("img", { name: "Каталист: ждёт вашего решения" });
    expect(img).toHaveAttribute("data-motion", "off");
    expect(img).toHaveAttribute("data-eyes", "wide");
  });

  test("«выключены»: глаза не следуют за голосом — громкость постоянная", () => {
    const { rerender } = render(
      <CrystalEnv.Provider value={{ motion: "off" }}>
        <CatalystCrystal state="listening" size={32} level={0.1} />
      </CrystalEnv.Provider>,
    );
    const before = screen.getByRole("img").style.getPropertyValue("--cr-level");
    rerender(
      <CrystalEnv.Provider value={{ motion: "off" }}>
        <CatalystCrystal state="listening" size={32} level={0.9} />
      </CrystalEnv.Provider>,
    );
    expect(screen.getByRole("img").style.getPropertyValue("--cr-level")).toBe(before);
  });

  test("системное «уменьшить движение» — без движения вовсе", () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      ...original(q),
      matches: q.includes("reduce"),
    })) as typeof window.matchMedia;
    try {
      render(<CatalystCrystal state="idle" size={128} />);
      expect(screen.getByRole("img")).toHaveAttribute("data-motion", "off");
    } finally {
      window.matchMedia = original;
    }
  });

  test("сон: глаза закрыты, линии вполсилы", () => {
    render(<CatalystCrystal state="sleeping" size={32} />);
    const img = screen.getByRole("img");
    expect(img).toHaveAttribute("data-eyes", "closed");
    expect(img).toHaveAttribute("data-dim");
  });

  test("скрытое окно — движение стоит", () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      render(<CatalystCrystal state="idle" size={32} />);
      expect(screen.getByRole("img")).toHaveAttribute("data-hidden");
    } finally {
      visibility.mockRestore();
    }
  });

  test("неподвижный кадр для снимков: время в переменной, атрибут на месте", () => {
    render(
      <CrystalEnv.Provider value={{ still: 1.5 }}>
        <CatalystCrystal state="thinking" size={32} />
      </CrystalEnv.Provider>,
    );
    const img = screen.getByRole("img");
    expect(img).toHaveAttribute("data-still");
    expect(img.style.getPropertyValue("--cr-t")).toBe("1.5");
  });
});

test("внутри подписанной кнопки кристалл без своей подсказки и не читается отдельно", () => {
  const { container } = render(
    <button type="button" aria-label="Каталист: свободен">
      <CatalystCrystal state="idle" size={16} decorative />
    </button>,
  );
  const cr = container.querySelector(".cr");
  expect(cr).toHaveAttribute("aria-hidden", "true");
  expect(cr).not.toHaveAttribute("data-tip");
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByRole("button", { name: "Каталист: свободен" })).toBeInTheDocument();
});
