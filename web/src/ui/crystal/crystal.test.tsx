import { act, render, screen } from "@testing-library/react";
import { changeLocale } from "../../app/i18n";
import { CatalystCrystal } from "./CatalystCrystal";
import { CrystalEnv, resetWebGL2Probe } from "./effects";
import { CRYSTAL, dot, faces, GIRDLE_Y, planeArray, silhouette, vertices, visibleFaces } from "./geometry";
import { LOOKS, tierOf } from "./look";
import { crystalSignals } from "./signals";
import { CRYSTAL_STATES, crystalState, DONE_MS, nextChangeIn, SLEEP_AFTER_MS } from "./state";
import { inputFromActivity } from "./useCatalystCrystalState";

afterEach(() => {
  resetWebGL2Probe();
  crystalSignals.reset();
});

describe("геометрия", () => {
  test("корона к павильону 3 к 2, ширина к высоте 10 к 12, как у значка кристалла", () => {
    expect(CRYSTAL.crown / CRYSTAL.pavilion).toBeCloseTo(1.5);
    expect(CRYSTAL.crown + CRYSTAL.pavilion).toBeCloseTo(1);
    expect(2 * CRYSTAL.radius).toBeCloseTo(10 / 12);
    expect(GIRDLE_Y).toBeCloseTo(-0.1);
  });

  test("12 плоскостей: центр внутри, каждая вершина на своих гранях и не снаружи остальных", () => {
    const fs = faces();
    expect(fs).toHaveLength(12);
    expect(planeArray()).toHaveLength(48);
    const { top, bottom, girdle } = vertices();
    for (const f of fs) {
      expect(dot(f.n, [0, 0, 0]) - f.h).toBeLessThan(0);
      for (const p of f.points) expect(dot(f.n, p) - f.h).toBeCloseTo(0);
      for (const p of [top, bottom, ...girdle]) expect(dot(f.n, p) - f.h).toBeLessThanOrEqual(1e-9);
    }
  });

  test("в проекции значка видны три грани короны и три павильона, силуэт — шестиугольник по крайним точкам", () => {
    const vis = visibleFaces();
    expect(vis.filter((f) => f.kind === "crown")).toHaveLength(3);
    expect(vis.filter((f) => f.kind === "pavilion")).toHaveLength(3);
    const s = silhouette();
    const xs = s.map((p) => p[0]);
    const ys = s.map((p) => p[1]);
    // ширина силуэта — диаметр пояса, высота — почти вся (наклон камеры 8°)
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(2 * CRYSTAL.radius * 0.78, 3);
    expect(Math.min(...ys)).toBeLessThan(-0.38);
    expect(Math.max(...ys)).toBeGreaterThan(0.38);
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
    expect(inputFromActivity({ keeper: true, activity: "background_error" }).error).toBe(true);
    expect(inputFromActivity({ keeper: true, offline: true }).error).toBe(true);
    expect(inputFromActivity({ keeper: false }).connected).toBe(false);
    expect(inputFromActivity({ keeper: true, sending: true }).running).toBe(true);
  });

  test("ничто не мигает чаще трёх раз в секунду", () => {
    for (const look of Object.values(LOOKS)) {
      if (look.beat) expect(1 / look.beat).toBeLessThan(3);
      // полоса света проходит грань не чаще 3 раз в секунду
      expect(look.spin * 6).toBeLessThan(3);
    }
  });
});

describe("кристалл", () => {
  test.each(CRYSTAL_STATES)("состояние %s сказано словами: для чтения с экрана и в подсказке", (state) => {
    render(<CatalystCrystal state={state} size={32} />);
    const img = screen.getByRole("img");
    expect(img.getAttribute("aria-label")).toMatch(/^Каталист: \S/);
    expect(img).toHaveAttribute("title", img.getAttribute("aria-label"));
    expect(img).toHaveAttribute("data-state", state);
  });

  test("по-английски — Catalyst", async () => {
    await act(() => changeLocale("en"));
    render(<CatalystCrystal state="thinking" size={20} />);
    expect(screen.getByRole("img", { name: "Catalyst: thinking" })).toBeInTheDocument();
    await act(() => changeLocale("ru"));
  });

  test("размеры: 16–20 плоский значок, 28–32 с гранями, большой без WebGL2 — упрощённый того же размера", () => {
    expect(tierOf(16)).toBe("flat");
    expect(tierOf(20)).toBe("flat");
    expect(tierOf(32)).toBe("faceted");
    const { container } = render(
      <>
        <CatalystCrystal state="idle" size={16} />
        <CatalystCrystal state="idle" size={32} />
        <CatalystCrystal state="idle" size={128} />
      </>,
    );
    const [flat, faceted, large] = [...container.querySelectorAll<HTMLElement>(".cr")];
    expect(flat?.querySelectorAll(".cr__face")).toHaveLength(0);
    expect(flat?.querySelector(".cr__half--crown")).not.toBeNull();
    expect(faceted?.querySelectorAll(".cr__face")).toHaveLength(6);
    expect(large).toHaveAttribute("data-view", "simple");
    expect(large?.style.getPropertyValue("--cr-size")).toBe("128px");
    expect(large?.querySelector("svg.cr__svg")).not.toBeNull();
  });

  test("«выключены» — неподвижный значок; цвет и слова на месте", () => {
    render(
      <CrystalEnv.Provider value={{ motion: "off" }}>
        <CatalystCrystal state="attention" size={32} />
      </CrystalEnv.Provider>,
    );
    const img = screen.getByRole("img", { name: "Каталист: ждёт вашего решения" });
    expect(img).toHaveAttribute("data-motion", "off");
    expect(img).toHaveAttribute("data-tone", "warm");
  });

  test("системное «уменьшить движение» выбирает «спокойные»: без полного вида", () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      ...original(q),
      matches: q.includes("reduce"),
    })) as typeof window.matchMedia;
    resetWebGL2Probe(true);
    try {
      render(<CatalystCrystal state="idle" size={128} />);
      const img = screen.getByRole("img");
      expect(img).toHaveAttribute("data-motion", "calm");
      expect(img).toHaveAttribute("data-view", "simple");
    } finally {
      window.matchMedia = original;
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
  expect(cr).not.toHaveAttribute("title");
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByRole("button", { name: "Каталист: свободен" })).toBeInTheDocument();
});
