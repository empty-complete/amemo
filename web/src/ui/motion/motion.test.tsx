import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { EffectBoundary } from "./EffectBoundary";
import {
  effectsLevel,
  moveMode,
  readEffectsChoice,
  resetCanvas2DProbe,
  resetWebGL2Probe,
  setEffectsChoice,
  watchMove,
} from "./effects";

// the lazy chunks: a test says whether they draw or throw
const lazyMode = vi.hoisted(() => ({ throw: false }));
const drawn = (name: string) => () => {
  if (lazyMode.throw) throw new Error(`${name} failed`);
  return <canvas data-testid={name} />;
};
vi.mock("./lazy/DictationSceneLive", () => ({ default: drawn("dictation-scene") }));
vi.mock("./lazy/ThinkingOrbLive", () => ({ default: drawn("thinking-orb") }));

const { DictationEffect } = await import("./DictationEffect");
const { drawFrame, stillLanes, laneCount } = await import("./spectrum");
const { ThinkingMark } = await import("./ThinkingMark");
const { CatalystAvatar } = await import("./CatalystAvatar");
const { canWave, playSaveWave } = await import("./saveWave");
const { waveAt } = await import("./fieldWave");

function Broken(): never {
  throw new Error("lost context");
}

function reduceMotion(on: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: on && query.includes("reduced-motion"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  localStorage.removeItem("amemo.effects");
  lazyMode.throw = false;
  resetWebGL2Probe(true);
  resetCanvas2DProbe(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  resetWebGL2Probe(null);
  resetCanvas2DProbe(null);
  vi.spyOn(console, "error").mockRestore();
});

describe("effects setting", () => {
  it("is «all» by default and «calm» under the system's reduced motion", () => {
    reduceMotion(false);
    expect(readEffectsChoice()).toBe("system");
    expect(effectsLevel()).toBe("all");
    reduceMotion(true);
    expect(effectsLevel()).toBe("calm");
  });

  it("keeps the person's choice over the system", () => {
    reduceMotion(true);
    setEffectsChoice("all");
    expect(effectsLevel()).toBe("all");
    setEffectsChoice("off");
    expect(localStorage.getItem("amemo.effects")).toBe("off");
    expect(effectsLevel()).toBe("off");
    setEffectsChoice("system");
    expect(localStorage.getItem("amemo.effects")).toBeNull();
    expect(effectsLevel()).toBe("calm");
  });
});

describe("motion of the page", () => {
  const root = document.documentElement;
  const boot = readFileSync(resolve(process.cwd(), "public/boot.js"), "utf8");
  afterEach(() => {
    localStorage.removeItem("amemo.motion");
    for (const name of ["data-move", "data-reduce-motion", "data-theme", "class"]) root.removeAttribute(name);
  });

  // the saved choice, the system asks for less motion, the test switch: the mode
  const modes: [string | null, boolean, string | null, string][] = [
    [null, false, null, "spring"],
    ["all", false, null, "spring"],
    ["calm", false, null, "calm"],
    ["off", false, null, "fade"],
    [null, true, null, "fade"],
    ["all", true, null, "fade"],
    ["calm", true, null, "fade"],
    ["all", true, "still", "still"],
  ];
  it.each(modes)("choice %s, reduced %s, switch %s: %s at once", (choice, reduced, motion, mode) => {
    reduceMotion(reduced);
    if (choice) localStorage.setItem("amemo.effects", choice);
    if (motion) localStorage.setItem("amemo.motion", motion);
    new Function(boot)();
    expect(root.dataset.move).toBe(mode);
    expect(root.dataset.reduceMotion).toBe(mode === "fade" ? "true" : undefined);
    // the application goes on by the same rule
    expect(moveMode()).toBe(mode);
  });

  it("follows the setting while the page lives", () => {
    reduceMotion(false);
    const stop = watchMove();
    expect(root).toHaveAttribute("data-move", "spring");
    setEffectsChoice("off");
    expect(root).toHaveAttribute("data-move", "fade");
    expect(root).toHaveAttribute("data-reduce-motion", "true");
    setEffectsChoice("calm");
    expect(root).toHaveAttribute("data-move", "calm");
    expect(root).not.toHaveAttribute("data-reduce-motion");
    stop();
  });
});

describe("error boundary", () => {
  it("shows the static form when an effect throws, and the rest stays", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <div>
        <EffectBoundary fallback={<span>still</span>}>
          <Broken />
        </EffectBoundary>
        <button type="button">Save</button>
      </div>,
    );
    expect(screen.getByText("still")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });
});

/** The capture card with its microphone button, as the home page has it. */
function Card({
  level = "recording" as const,
  onStop = () => {},
}: {
  level?: "recording";
  onStop?: () => void;
}) {
  const [mic, setMic] = useState<HTMLButtonElement | null>(null);
  return (
    <form className="thought-composer" data-testid="card">
      <textarea aria-label="Мысль" />
      <button type="button" ref={setMic}>
        mic
      </button>
      <DictationEffect phase={level} stream={null} text="" anchor={mic} onStop={onStop} />
    </form>
  );
}

describe("dictation scene", () => {
  it("covers the capture card with effects on", async () => {
    render(<Card />);
    expect(await screen.findByTestId("dictation-scene")).toBeInTheDocument();
    expect(screen.getByTestId("card")).toContainElement(screen.getByTestId("dictation-scene"));
  });

  it("stays under «calm»", async () => {
    setEffectsChoice("calm");
    render(<Card />);
    expect(await screen.findByTestId("dictation-scene")).toBeInTheDocument();
  });

  it("is the ordinary level meter with effects off", () => {
    setEffectsChoice("off");
    render(<Card />);
    expect(screen.getByTestId("fx-level-meter")).toBeInTheDocument();
    expect(screen.queryByTestId("dictation-scene")).toBeNull();
  });

  it("is the level meter where no canvas draws", () => {
    resetCanvas2DProbe(false);
    render(<Card />);
    expect(screen.getByTestId("fx-level-meter")).toBeInTheDocument();
  });

  it("leaves the field as it was when the scene throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    lazyMode.throw = true;
    render(<Card />);
    await act(async () => {});
    expect(screen.queryByTestId("dictation-scene")).toBeNull();
    expect(screen.getByTestId("card")).not.toHaveAttribute("data-scene");
    expect(screen.getByRole("textbox", { name: "Мысль" })).toBeVisible();
  });

  it("stops on Esc", async () => {
    const onStop = vi.fn();
    render(<Card onStop={onStop} />);
    await screen.findByTestId("dictation-scene");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

describe("spectrum", () => {
  /** A 2D context that records where bars are drawn. */
  function recorder() {
    const xs: number[] = [];
    const gradient = { addColorStop: () => {} };
    const ctx = {
      clearRect: () => {},
      beginPath: () => {},
      moveTo: (x: number) => xs.push(x),
      lineTo: () => {},
      quadraticCurveTo: () => {},
      stroke: () => {},
      arc: () => {},
      fill: () => {},
      fillRect: () => {},
      createRadialGradient: () => gradient,
      createLinearGradient: () => gradient,
    } as unknown as CanvasRenderingContext2D;
    return { ctx, xs };
  }
  const geo = { width: 640, height: 110, cx: 320, cy: 50, r: 30, foot: 26 };

  it("never draws a bar inside the core, however loud the voice", () => {
    for (const loud of [0, 0.5, 1]) {
      const { ctx, xs } = recorder();
      drawFrame(ctx, geo, stillLanes(laneCount(geo.width), 1), loud, 1, {
        ink: "#000",
        core: "#111",
        pull: true,
      });
      expect(xs.length).toBeGreaterThan(50);
      for (const x of xs) expect(Math.abs(x - geo.cx)).toBeGreaterThanOrEqual(geo.r * 0.9 - 1e-9);
    }
  });

  it("pulls the bars closer to the core as the voice gets louder", () => {
    const near = (loud: number) => {
      const { ctx, xs } = recorder();
      drawFrame(ctx, geo, stillLanes(laneCount(geo.width), 1), loud, 1, {
        ink: "#000",
        core: "#111",
        pull: true,
      });
      return xs.filter((x) => Math.abs(x - geo.cx) < geo.r * 2).length;
    };
    expect(near(1)).toBeGreaterThan(near(0) * 1.5);
  });

  it("draws only the level line under «calm»", () => {
    const { ctx, xs } = recorder();
    drawFrame(ctx, geo, stillLanes(laneCount(geo.width), 1), 0.5, 1, {
      ink: "#000",
      core: "#111",
      pull: false,
    });
    expect(xs).toHaveLength(2);
  });
});

describe("thinking mark", () => {
  it("draws the orb and says the state in text", async () => {
    render(<ThinkingMark what="searching" label="Думает…" />);
    expect(await screen.findByTestId("thinking-orb")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Думает…");
  });

  it("shows the text indicator with effects off", () => {
    setEffectsChoice("off");
    render(<ThinkingMark what="searching" label="Думает…" />);
    expect(screen.queryByTestId("thinking-orb")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Думает…");
  });

  it("shows still dots when the orb throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    lazyMode.throw = true;
    const { container } = render(<ThinkingMark what="composing" label="Думает…" />);
    await act(async () => {});
    expect(container.querySelector(".fx-dots")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Думает…");
  });
});

describe("Catalyst avatar", () => {
  it("is Catalyst's crystal, decorative, with the state of the panel slot", () => {
    // в шапке кристалл следит за Каталистом сам: ему нужен клиент запросов
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <CatalystAvatar size={32} state="working" />
      </QueryClientProvider>,
    );
    const face = container.querySelector(".fx-avatar");
    expect(face).toHaveAttribute("data-state", "working");
    expect(face).toHaveAttribute("aria-hidden", "true");
    expect(face?.querySelector("svg")).toBeInTheDocument();
    expect(container.querySelector("canvas")).toBeNull();
  });
});

describe("save wave", () => {
  it("runs only with «all» and WebGL2", () => {
    reduceMotion(false);
    expect(canWave()).toBe(true);
    setEffectsChoice("calm");
    expect(canWave()).toBe(false);
    setEffectsChoice("off");
    expect(canWave()).toBe(false);
    setEffectsChoice("all");
    resetWebGL2Probe(false);
    expect(canWave()).toBe(false);
  });

  it("does nothing and says so when it cannot run", () => {
    setEffectsChoice("off");
    const root = document.createElement("main");
    expect(playSaveWave(root, document.createElement("form"))).toBe(false);
    // allowed, but the drawing context does not come: the static path stays as well
    setEffectsChoice("all");
    reduceMotion(false);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    expect(playSaveWave(root, document.createElement("form"))).toBe(false);
    expect(root.querySelector("canvas")).toBeNull();
  });

  it("starts at the outline of the field and ends out of sight", () => {
    const first = waveAt(0, 900, true);
    expect(first.front).toBe(0);
    // the line on the outline shows from the first frame: nothing waits for the band to build up
    expect(first.line).toBeGreaterThan(0.3);
    const last = waveAt(1, 900, true);
    expect(last.front).toBe(900);
    expect(last.band + last.line).toBe(0);
    let before = -1;
    for (let at = 0; at <= 1; at += 0.05) {
      const { front } = waveAt(at, 900, false);
      expect(front).toBeGreaterThan(before);
      before = front;
    }
  });
});
