import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { changeLocale } from "../../app/i18n";
import en from "../../i18n/en.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { chooseValue, selectTrigger } from "../../test/select";
import { crystalSignals } from "../../ui/crystal/signals";
import { resetCanvas2DProbe } from "../../ui/motion/effects";
import { settingsWindow } from "../settings/store";
import type { SpeechSettings } from "./api";
import { DictationButton } from "./DictationButton";
import { SpeechSection } from "./SpeechSection";

// the dictation scene's chunk throws: dictation must not notice
vi.mock("../../ui/motion/lazy/DictationSceneLive", () => ({
  default: () => {
    throw new Error("ring failed");
  },
}));
vi.mock("./audio", () => ({
  pcmWav: async () => new Blob(["pcm"], { type: "audio/wav" }),
  recordingSeconds: 180,
}));
const model = "Systran/faster-whisper-tiny";
const initial: SpeechSettings = {
  model,
  language: "auto",
  runtime: true,
  downloading: null,
  download: null,
  failure: null,
  models: [{ id: model, label: "Whisper Tiny", name: null, installed: true, size_mb: 78 }],
};
const originalMedia = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
function device(getUserMedia: () => Promise<unknown>) {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  vi.stubGlobal("OfflineAudioContext", class {});
  vi.stubGlobal(
    "MediaRecorder",
    class {
      state = "inactive";
      mimeType = "audio/webm";
      onstop?: () => void;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.onstop?.();
      }
    },
  );
}
function state(value = initial) {
  server.use(http.get("/api/v1/speech", () => HttpResponse.json(value)));
}
beforeEach(async () => {
  await changeLocale("en");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalMedia) Object.defineProperty(navigator, "mediaDevices", originalMedia);
  else Reflect.deleteProperty(navigator, "mediaDevices");
});

it("opens dictation settings before asking for the mic when no model is installed", async () => {
  state({ ...initial, model: null, models: [] });
  const open = vi.spyOn(settingsWindow, "open");
  const ask = vi.fn();
  device(ask);
  await renderWithApp(<DictationButton onTranscript={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", { name: "Dictate a thought" }));
  await waitFor(() => expect(open).toHaveBeenCalledWith("speech"));
  expect(ask).not.toHaveBeenCalled();
});

it("stops the track if microphone permission arrives after cancellation", async () => {
  state();
  let grant!: (stream: unknown) => void;
  const track = { stop: vi.fn() };
  device(
    () =>
      new Promise((resolve) => {
        grant = resolve;
      }),
  );
  const onTranscript = vi.fn();
  await renderWithApp(<DictationButton onTranscript={onTranscript} />);
  await userEvent.click(screen.getByRole("button", { name: "Dictate a thought" }));
  await waitFor(() => expect(grant).toBeTypeOf("function"));
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => grant({ getTracks: () => [track] }));
  expect(track.stop).toHaveBeenCalled();
  expect(onTranscript).not.toHaveBeenCalled();
});

it("delivers only the returned text and releases the mic before awaiting transcription", async () => {
  state();
  const stop = vi.fn();
  const onTranscript = vi.fn();
  const busy = vi.fn();
  device(async () => ({ getTracks: () => [{ stop }] }));
  server.use(
    http.post("/api/v1/speech/transcribe", async ({ request }) => {
      expect(stop).toHaveBeenCalled();
      expect(request.headers.get("content-type")).toBe("audio/wav");
      return HttpResponse.json({ text: "Оставить исходные слова", language: "ru" });
    }),
  );
  await renderWithApp(<DictationButton onTranscript={onTranscript} onBusyChange={busy} />);
  await userEvent.click(screen.getByRole("button", { name: "Dictate a thought" }));
  await userEvent.click(await screen.findByRole("button", { name: "Finish dictation" }));
  await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("Оставить исходные слова"));
  expect(busy.mock.calls).toEqual([[true], [false]]);
});

it("only downloads the custom repository on explicit request and saves the language", async () => {
  let value = initial;
  const models: string[] = [];
  server.use(
    http.get("/api/v1/speech", () => HttpResponse.json(value)),
    http.post("/api/v1/speech/models", async ({ request }) => {
      const body = (await request.json()) as { model: string };
      models.push(body.model);
      return HttpResponse.json(value, { status: 202 });
    }),
    http.put("/api/v1/speech", async ({ request }) => {
      const body = (await request.json()) as { language: "ru" };
      value = { ...value, ...body };
      return HttpResponse.json(value);
    }),
  );
  await renderWithApp(<SpeechSection />);
  await screen.findByRole("button", { name: /Spoken language$/ });
  await chooseValue(userEvent.setup(), "Spoken language", "ru");
  await waitFor(() => expect(selectTrigger("Spoken language")).toHaveTextContent("Русский"));
  // a model from elsewhere is a rare need: its field is under one line
  await userEvent.click(screen.getByRole("button", { name: "Another model" }));
  const field = await screen.findByRole("textbox", { name: "Hugging Face model" });
  await userEvent.type(field, "other/voice");
  expect(models).toEqual([]);
  await userEvent.click(within(field.closest("form") as HTMLElement).getByRole("button"));
  await waitFor(() => expect(models).toEqual(["other/voice"]));
});

it("says what went wrong in the row of its model, with one button to try again", async () => {
  state({
    ...initial,
    model: "tiny",
    failure: { model: "base", label: "Base", code: "speech_download_failed" },
    models: [
      { id: "tiny", label: "Tiny", name: null, installed: true, size_mb: 78 },
      { id: "base", label: "Base", name: "fast", installed: false, size_mb: 148 },
    ],
  });
  await renderWithApp(<SpeechSection />);
  const list = await screen.findByRole("list", { name: "Models" });
  const [tiny, base] = within(list).getAllByRole("listitem") as [HTMLElement, HTMLElement];
  expect(within(base).getByRole("alert")).toHaveTextContent(en.speech.errors.speech_download_failed);
  expect(within(base).getByRole("button")).toHaveAccessibleName("Retry");
  expect(within(tiny).queryByRole("alert")).toBeNull();
});

it("a model named by hand that did not download keeps a row with the reason and «Retry»", async () => {
  let value: SpeechSettings = {
    ...initial,
    failure: { model: "other/voice", label: "voice", code: "speech_download_failed" },
  };
  server.use(
    http.get("/api/v1/speech", () => HttpResponse.json(value)),
    http.post("/api/v1/speech/models", async ({ request }) => {
      const { model: downloading } = (await request.json()) as { model: string };
      const under = { model: downloading, label: "voice", bytes: 0, total: null };
      value = { ...initial, downloading, download: { ...under, phase: "checking" } };
      return HttpResponse.json(value, { status: 202 });
    }),
  );
  await renderWithApp(<SpeechSection />);
  // the person comes back after the download: «Another model» is closed, the row is in the list
  const row = within((await screen.findByText("voice")).closest("li") as HTMLElement);
  expect(row.getByRole("alert")).toHaveTextContent(en.speech.errors.speech_download_failed);
  await userEvent.click(row.getByRole("button", { name: "Retry" }));
  expect(await row.findByRole("status")).toHaveTextContent("Downloading…");
  expect(row.queryByRole("alert")).toBeNull();
});

it("records and transcribes when the dictation scene fails", async () => {
  resetCanvas2DProbe(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  state();
  const stop = vi.fn();
  const onTranscript = vi.fn();
  device(async () => ({ getTracks: () => [{ stop }], getAudioTracks: () => [{ stop }] }));
  server.use(
    http.post("/api/v1/speech/transcribe", () => HttpResponse.json({ text: "Сцена упала", language: "ru" })),
  );
  try {
    const { container } = await renderWithApp(
      <form className="thought-composer">
        <DictationButton onTranscript={onTranscript} />
      </form>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Dictate a thought" }));
    const finish = await screen.findByRole("button", { name: "Finish dictation" });
    await act(async () => {});
    expect(container.querySelector(".thought-composer")).not.toHaveAttribute("data-scene");
    await userEvent.click(finish);
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("Сцена упала"));
  } finally {
    resetCanvas2DProbe(null);
  }
});

it("the Catalyst crystal listens while the microphone records, and stops listening after", async () => {
  state();
  device(async () => ({ getTracks: () => [{ stop: () => {} }] }));
  server.use(
    http.post("/api/v1/speech/transcribe", () => HttpResponse.json({ text: "Слово", language: "ru" })),
  );
  await renderWithApp(<DictationButton onTranscript={() => {}} />);
  expect(crystalSignals.get().dictating).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "Dictate a thought" }));
  await screen.findByRole("button", { name: "Finish dictation" });
  expect(crystalSignals.get().dictating).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "Finish dictation" }));
  await waitFor(() => expect(crystalSignals.get()).toMatchObject({ dictating: false, level: 0 }));
});
