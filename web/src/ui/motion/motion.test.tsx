import { act, render, screen } from "@testing-library/react";
import { EffectBoundary } from "./EffectBoundary";
import {
  effectsLevel,
  readEffectsChoice,
  resetCanvas2DProbe,
  resetWebGL2Probe,
  setEffectsChoice,
} from "./effects";

// the lazy chunks: a test says whether they draw or throw
const lazyMode = vi.hoisted(() => ({ throw: false }));
const drawn = (name: string) => () => {
  if (lazyMode.throw) throw new Error(`${name} failed`);
  return <canvas data-testid={name} />;
};
vi.mock("./lazy/VoiceRingLive", () => ({ default: drawn("voice-ring") }));
vi.mock("./lazy/ThinkingOrbLive", () => ({ default: drawn("thinking-orb") }));
vi.mock("./lazy/BotAvatarLive", () => ({ default: drawn("bot-avatar") }));

const { VoiceRingMark } = await import("./VoiceRingMark");
const { ThinkingMark } = await import("./ThinkingMark");
const { CatalystAvatar } = await import("./CatalystAvatar");
const { canWave, playSaveWave } = await import("./saveWave");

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

describe("voice ring", () => {
  it("draws the ring with effects on", async () => {
    render(<VoiceRingMark phase="recording" stream={null} />);
    expect(await screen.findByTestId("voice-ring")).toBeInTheDocument();
  });

  it("stays on under «calm»", async () => {
    setEffectsChoice("calm");
    render(<VoiceRingMark phase="recording" stream={null} />);
    expect(await screen.findByTestId("voice-ring")).toBeInTheDocument();
  });

  it("is a plain level meter with effects off", () => {
    setEffectsChoice("off");
    render(<VoiceRingMark phase="recording" stream={null} />);
    expect(screen.getByTestId("fx-level-meter")).toBeInTheDocument();
    expect(screen.queryByTestId("voice-ring")).toBeNull();
  });

  it("is a plain level meter without WebGL2", () => {
    resetWebGL2Probe(false);
    render(<VoiceRingMark phase="recording" stream={null} />);
    expect(screen.getByTestId("fx-level-meter")).toBeInTheDocument();
  });

  it("falls back to the meter when the ring throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    lazyMode.throw = true;
    render(<VoiceRingMark phase="recording" stream={null} />);
    expect(await screen.findByTestId("fx-level-meter")).toBeInTheDocument();
  });

  it("is hidden from assistive technology", () => {
    const { container } = render(<VoiceRingMark phase="transcribing" stream={null} />);
    expect(container.querySelector(".fx-voice")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector(".fx-voice")).toHaveAttribute("data-state", "processing");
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
  it("is a still avatar where no canvas draws", () => {
    resetCanvas2DProbe(false);
    const { container } = render(<CatalystAvatar state="working" />);
    expect(container.querySelector(".fx-avatar__still")).toHaveAttribute("data-state", "working");
  });

  it("draws the figure", async () => {
    render(<CatalystAvatar state="working" />);
    expect(await screen.findByTestId("bot-avatar")).toBeInTheDocument();
  });

  it("is a still avatar with effects off or on an error", async () => {
    setEffectsChoice("off");
    const { container, unmount } = render(<CatalystAvatar state="sleeping" />);
    expect(container.querySelector(".fx-avatar__still")).toHaveAttribute("data-state", "sleeping");
    unmount();
    setEffectsChoice("all");
    vi.spyOn(console, "error").mockImplementation(() => {});
    lazyMode.throw = true;
    const again = render(<CatalystAvatar state="default" />);
    await act(async () => {});
    expect(again.container.querySelector(".fx-avatar__still")).toBeInTheDocument();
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

  it("does nothing and reports so when it cannot run", async () => {
    setEffectsChoice("off");
    const root = document.createElement("main");
    const run = playSaveWave(root, document.createElement("div"), new DOMRect(0, 0, 32, 32));
    await expect(run.started).resolves.toBe(false);
    expect(root.querySelector("canvas")).toBeNull();
  });
});
