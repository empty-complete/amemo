import { act, cleanup, render, screen } from "@testing-library/react";
import { changeLocale } from "../../app/i18n";
import { CatalystCrystal } from "./CatalystCrystal";
import { OUTLINE } from "./CrystalGlyph";
import { CrystalEnv, type CrystalMotion } from "./effects";
import { LOOKS, strokes, tierOf } from "./look";
import { crystalSignals } from "./signals";
import { CRYSTAL_STATES, type CrystalState, crystalState, DONE_MS, nextChangeIn } from "./state";
import { advance, brake, facets, HALF, type Spin, standing } from "./turn";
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
    expect(container.querySelector(".cr__inner")?.getAttribute("d")).toBe(facets(0));
    expect(container.querySelector(".cr__eye--l")).toHaveAttribute("d", "M58 60V66");
    expect(container.querySelector(".cr__eye--r")).toHaveAttribute("d", "M70 60V66");
    // ни градиентов, ни заливок, ни свечения
    expect(
      container.querySelectorAll("linearGradient, radialGradient, polygon, ellipse, canvas"),
    ).toHaveLength(0);
  });

  test("толщина линий по нарисованному размеру, как в файле; маленький — как соседние значки", () => {
    expect(strokes(128)).toEqual({ edges: 2, inner: 2, eyes: 4.5 });
    expect(strokes(48)).toEqual({ edges: 3, inner: 3, eyes: 5.5 });
    expect(strokes(32)).toEqual({ edges: 4, inner: 4, eyes: 6 });
    // 1,5 px при 16 px — как у значков рядом, рёбра внутри — 1 px
    expect(strokes(16)).toEqual({ edges: 12, inner: 8, eyes: 12 });
  });

  test.each([
    [16, "1px"],
    [24, "2px"],
    [40, "2px"],
    [128, "3px"],
  ])("паря, фигура в %i px поднимается на %s", (size, up) => {
    // стоит: поворот оставил бы свой кадр тестам, где время в руках
    render(<CatalystCrystal state="idle" size={size} />);
    expect(screen.getByRole("img").style.getPropertyValue("--cr-up")).toBe(up);
  });

  test("меньше 24 px — внешний контур и глаза, рёбра ждут поворота", () => {
    const { container } = render(
      <>
        <CatalystCrystal state="idle" size={16} />
        <CatalystCrystal state="idle" size={32} />
      </>,
    );
    const [flat, full] = [...container.querySelectorAll<HTMLElement>(".cr")];
    expect(tierOf(20)).toBe("flat");
    expect(flat).toHaveAttribute("data-tier", "flat");
    expect(flat).not.toHaveAttribute("data-turn");
    expect(flat?.querySelector(".cr__eye--l")).toHaveAttribute("d", "M50 60V66");
    expect(full).toHaveAttribute("data-tier", "full");
  });

  test.each([
    [20, "8px"],
    [40, "10px"],
    [128, "14px"],
  ])("кружок у фигуры %i px: есть, сменил вид, ушёл", (size, width) => {
    const view = (dot?: "new" | "needs" | "seen") => <CatalystCrystal state="idle" size={size} dot={dot} />;
    const { rerender } = render(view());
    const img = screen.getByRole("img");
    expect(img).not.toHaveAttribute("data-dot");
    expect(img.style.getPropertyValue("--cr-dot")).toBe(width);
    for (const dot of ["new", "needs", "seen"] as const) {
      rerender(view(dot));
      expect(img).toHaveAttribute("data-dot", dot);
    }
    // уходит в своём виде
    rerender(view());
    expect(img).not.toHaveAttribute("data-dot");
    expect(img.querySelector(".cr__dot")).toHaveAttribute("data-kind", "seen");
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
    [{ ...on, doneAt: now - 100 }, "done"],
    [on, "idle"],
  ] as const)("%o → %s", (input, state) => {
    expect(crystalState(input, now)).toBe(state);
  });

  test("«готово» держится 1,2 с, потом покой; покой сам не кончается", () => {
    const input = { connected: true, doneAt: now };
    expect(crystalState(input, now + DONE_MS - 1)).toBe("done");
    expect(crystalState(input, now + DONE_MS)).toBe("idle");
    expect(nextChangeIn(input, now + 200)).toBe(DONE_MS - 200);
    expect(nextChangeIn(input, now + DONE_MS)).toBeNull();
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

  test("что стоит, узнаётся по глазам; думает и отвечает — по повороту", () => {
    const poses = Object.values(LOOKS).map((l) => `${l.eyes}|${l.turn}`);
    expect(new Set(poses).size).toBe(CRYSTAL_STATES.length);
    expect(Object.entries(LOOKS).flatMap(([state, l]) => (l.turn ? [[state, l.turn]] : []))).toEqual([
      ["thinking", 90],
      ["answering", 30],
    ]);
  });

  test("«готово» — довольные глаза-дуги", () => {
    const { container } = render(<CatalystCrystal state="done" size={128} />);
    expect(container.querySelector(".cr__eye--l")?.getAttribute("d")).toMatch(/Q/);
  });
});

describe("поворот", () => {
  test("в покое и через половину оборота — рисунок владельца", () => {
    expect(facets(0)).toBe(
      "M64 11 37.00 80.00 64 118M64 11 91.00 80.00 64 118M21 77 37.00 80.00 91.00 80.00 107 77",
    );
    expect(facets(HALF)).toBe(facets(0));
    expect(facets(40)).not.toBe(facets(0));
  });

  test("ребро рождается и гаснет на контуре: ничто не прыгает", () => {
    // углы пояса по кадрам в полградуса: новый и пропавший стоят у края рисунка
    const belt = (deg: number) => [...facets(deg).matchAll(/M64 11 (\S+) /g)].map((m) => Number(m[1]));
    for (let deg = 0.5; deg <= HALF; deg += 0.5) {
      const [before, after] = [belt(deg - 0.5), belt(deg)];
      const gone = before.filter((x) => !after.some((y) => Math.abs(x - y) < 1));
      const born = after.filter((x) => !before.some((y) => Math.abs(x - y) < 1));
      for (const x of [...gone, ...born]) expect(Math.abs(x - 64)).toBeGreaterThan(42.5);
    }
  });

  test("тормозит вперёд и плавно до рисунка владельца; ошибка останавливает за полсекунды", () => {
    const stop = (quick: boolean) => {
      const spin: Spin = { ...standing(), mode: "runs", goal: 90 };
      for (let i = 0; i < 60; i++) advance(spin, 1 / 30);
      expect(spin.speed).toBeCloseTo(90, 0);
      brake(spin, quick);
      let time = 0;
      for (let was = spin.angle; ; was = spin.angle) {
        advance(spin, 1 / 30);
        time += 1 / 30;
        if (spin.mode === "stands") break;
        expect(spin.angle).toBeGreaterThanOrEqual(was);
      }
      expect(spin.angle).toBe(0);
      return time;
    };
    expect(stop(false)).toBeLessThan(1.3);
    expect(stop(true)).toBeLessThan(0.6);
  });

  /** Кадры и таймеры в руках теста: время идёт по 40 мс. */
  const clock = () => {
    vi.useFakeTimers();
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((f) => frames.push(f));
    let now = 1000;
    const run = (ms: number) => {
      for (const end = now + ms; now < end; now += 40) {
        act(() => {
          vi.advanceTimersByTime(40);
        });
        for (const f of frames.splice(0)) f(now);
      }
    };
    const end = () => {
      // фигур больше нет: последний кадр никого не рисует и не просит следующего
      cleanup();
      run(40);
      vi.restoreAllMocks();
      vi.useRealTimers();
    };
    return { frames, run, end };
  };
  const view = (state: CrystalState, motion: CrystalMotion = "all", still = false) => (
    <CrystalEnv.Provider value={{ motion }}>
      <CatalystCrystal state={state} size={20} still={still} />
    </CrystalEnv.Provider>
  );
  const line = () => document.querySelector(".cr__inner")?.getAttribute("d");
  const outline = () => document.querySelector(".cr__edges")?.getAttribute("d");

  test("«думает» пишет кадры в рёбра, контур и глаза стоят; перестав, он встаёт и кадры кончаются", () => {
    const { frames, run, end } = clock();
    try {
      const { rerender } = render(view("thinking"));
      run(1000);
      expect(line()).not.toBe(facets(0));
      expect(outline()).toBe(OUTLINE);
      expect(document.querySelector(".cr__eye--l")).toHaveAttribute("d", "M50 60V66");
      expect(screen.getByRole("img")).toHaveAttribute("data-turn");
      rerender(view("listening"));
      run(1400);
      expect(line()).toBe(facets(0));
      expect(screen.getByRole("img")).not.toHaveAttribute("data-turn");
      expect(frames).toHaveLength(0);
    } finally {
      end();
    }
  });

  test("в покое стоит 6–10 секунд, поворачивается на пол-оборота и снова стоит; моргает", () => {
    const { frames, run, end } = clock();
    try {
      render(view("idle"));
      const img = screen.getByRole("img");
      run(5900);
      expect(line()).toBe(facets(0));
      expect(frames).toHaveLength(0);
      run(4200);
      expect(img).toHaveAttribute("data-turn");
      run(6000);
      expect(line()).toBe(facets(0));
      expect(img).not.toHaveAttribute("data-turn");
      // стоит: следующий поворот не раньше чем через шесть секунд
      expect(frames).toHaveLength(0);
      const blinks: boolean[] = [];
      for (let i = 0; i < 250; i++) {
        run(40);
        blinks.push(img.hasAttribute("data-blink"));
      }
      expect(blinks).toContain(true);
      expect(blinks.filter(Boolean).length).toBeLessThan(10);
    } finally {
      end();
    }
  });

  test.each([
    ["спокойные эффекты", "calm", false],
    ["выключенные эффекты", "off", false],
    ["значок в списке", "all", true],
  ] as const)("не поворачивается: %s", (_, motion, still) => {
    const { frames, run, end } = clock();
    try {
      render(view("thinking", motion, still));
      run(2000);
      expect(line()).toBe(facets(0));
      expect(frames).toHaveLength(0);
    } finally {
      end();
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

  test("не подключён: глаза закрыты", () => {
    render(<CatalystCrystal state="sleeping" size={32} />);
    expect(screen.getByRole("img")).toHaveAttribute("data-eyes", "closed");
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
