import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { q } from "../../api/queries";
import { changeLocale } from "../../app/i18n";
import { TopBar } from "../../app/shell/TopBar";
import en from "../../i18n/en.json";
import { db } from "../../mocks/db";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { DraftsOrHome } from "../../test/drafts";
import { renderWithApp } from "../../test/render";
import { chooseValue, selectTrigger } from "../../test/select";
import { crystalSignals } from "../../ui/crystal/signals";
import { resetCanvas2DProbe } from "../../ui/motion/effects";
import { SettingsMessage } from "../settings/Message";
import { settingsWindow } from "../settings/store";
import { readQuickDrafts } from "../write/quickDrafts";
import { type SpeechSettings, speechSettings, transcribe } from "./api";
import { DictationButton } from "./DictationButton";
import { SpeechSection } from "./SpeechSection";

// the dictation scene's chunk throws: dictation must not notice
vi.mock("../../ui/motion/lazy/DictationSceneLive", () => ({
  default: () => {
    throw new Error("ring failed");
  },
}));
const recognised = vi.hoisted(() => [] as Blob[]);
vi.mock("./audio", () => ({
  pcmWav: async (sound: Blob) => {
    recognised.push(sound);
    return new Blob(["pcm"], { type: "audio/wav" });
  },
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
/** The last recorder made; `said` is what it hands over when it stops, without it nothing was recorded. */
let made: { onerror?: () => void; stop: () => void } | undefined;
function device(getUserMedia: () => Promise<unknown>, said = "") {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  vi.stubGlobal("OfflineAudioContext", class {});
  vi.stubGlobal(
    "MediaRecorder",
    class {
      state = "inactive";
      mimeType = "audio/webm";
      onstop?: () => void;
      onerror?: () => void;
      ondataavailable?: (event: { data: Blob }) => void;
      start() {
        this.state = "recording";
        made = this;
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([said]) });
        this.onstop?.();
      }
    },
  );
}
function state(value = initial) {
  server.use(http.get("/api/v1/speech", () => HttpResponse.json(value)));
}
const microphone = async () => ({ getTracks: () => [{ stop: () => {} }] });
/** The service answers the recognitions in turn: a refusal by its code, or the words. */
function answers(...list: { code?: string; text?: string }[]) {
  server.use(
    http.post("/api/v1/speech/transcribe", () => {
      const { code, text } = list.shift() ?? {};
      return code
        ? HttpResponse.json(
            { type: "about:blank", title: code, status: 409, code, detail: code },
            { status: 409, headers: { "content-type": "application/problem+json" } },
          )
        : HttpResponse.json({ text, language: "ru" });
    }),
  );
}
async function dictate() {
  await userEvent.click(screen.getByRole("button", { name: "Speak" }));
  await userEvent.click(await screen.findByRole("button", { name: "Finish" }));
}
beforeEach(async () => {
  await changeLocale("en");
});
afterEach(() => {
  recognised.length = 0;
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalMedia) Object.defineProperty(navigator, "mediaDevices", originalMedia);
  else Reflect.deleteProperty(navigator, "mediaDevices");
});

it("the empty home field asks for speech before the talk opens", async () => {
  await changeLocale("ru");
  state();
  answers({ text: "Слово" });
  device(microphone, "speech");
  await renderWithApp(<DraftsOrHome />);
  await userEvent.click(await screen.findByRole("button", { name: "Сказать" }));
  const field = await screen.findByPlaceholderText("Диктуйте");
  await userEvent.click(screen.getByRole("button", { name: "Закончить" }));
  await waitFor(() => expect(field).toHaveValue("Слово"));
});

it("Escape keeps selected words, Enter sends them with both dictations", async () => {
  state();
  answers({ text: "new words" }, { text: "later" });
  device(microphone, "speech");
  await renderWithApp(<DraftsOrHome />);
  const field = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "one two three" } });
  field.setSelectionRange(4, 7);
  await userEvent.click(screen.getByRole("button", { name: "Speak" }));
  await screen.findByRole("button", { name: "Finish" });
  expect(screen.getByRole("button", { name: "Add a file" })).toBeDisabled();
  fireEvent.keyDown(field, { key: "Escape" });
  await waitFor(() => expect(field).toHaveValue("one two three new words"));
  expect(readQuickDrafts()[0]?.text).toBe("one two three new words");
  expect(db.submits).toBe(0);
  await userEvent.click(screen.getByRole("button", { name: "Speak" }));
  await screen.findByRole("button", { name: "Finish" });
  field.setSelectionRange(field.value.length, field.value.length);
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(field).toHaveValue(""));
  expect(db.submits).toBe(1);
  expect(JSON.stringify(db.views)).toContain("one two three new words later");
});

it("dictation in the sheet survives closing with Escape and never submits by itself", async () => {
  state();
  answers({ text: "spoken" });
  device(microphone, "speech");
  const { client } = await renderWithApp(<TopBar />);
  await act(async () => {
    await client.fetchQuery(q.session());
  });
  fireEvent.keyDown(window, { code: "KeyN", ctrlKey: true });
  const sheet = within(await screen.findByRole("dialog"));
  const field = sheet.getByRole("textbox");
  await userEvent.type(field, "typed");
  await dictate();
  await waitFor(() => expect(field).toHaveValue("typed spoken"));
  fireEvent.keyDown(field, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(readQuickDrafts()[0]?.text).toBe("typed spoken");
  expect(db.submits).toBe(0);
});

it("a local service can start dictation and return words without an internet connection", async () => {
  state();
  answers({ text: "Offline words" });
  device(microphone, "speech");
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
  await renderWithApp(<DraftsOrHome />);
  const field = await screen.findByRole("textbox");
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  fireEvent(window, new Event("offline"));
  try {
    expect(screen.getByRole("button", { name: "Speak" })).toBeEnabled();
    await dictate();
    await waitFor(() => expect(field).toHaveValue("Offline words"));
  } finally {
    online.mockRestore();
    fireEvent(window, new Event("online"));
  }
});

it.each([{ owner: false }, { role: "member" }, { off: ["speech"] }])(
  "omits the microphone where speech is unavailable, %o",
  async (scope) => {
    server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, ...scope })));
    await renderWithApp(<DraftsOrHome />);
    await screen.findByRole("textbox");
    expect(screen.queryByRole("button", { name: "Speak" })).toBeNull();
  },
);

it("leaving a field keeps the interrupted sound only for that field", async () => {
  state();
  answers({ text: "Still here" });
  device(microphone, "speech");
  const insert = vi.fn();
  const first = await renderWithApp(<DictationButton resumeKey="one" onTranscript={insert} />);
  await userEvent.click(screen.getByRole("button", { name: "Speak" }));
  await screen.findByRole("button", { name: "Finish" });
  first.unmount();
  const second = await renderWithApp(<DictationButton resumeKey="two" onTranscript={insert} />);
  expect(screen.queryByRole("button", { name: "Again" })).toBeNull();
  second.unmount();
  await renderWithApp(<DictationButton resumeKey="one" onTranscript={insert} />);
  await userEvent.click(await screen.findByRole("button", { name: "Again" }));
  await waitFor(() => expect(insert).toHaveBeenCalledWith("Still here"));
});

it("opens dictation settings before asking for the mic when no model is installed", async () => {
  state({ ...initial, model: null, models: [] });
  const open = vi.spyOn(settingsWindow, "open");
  const ask = vi.fn();
  device(ask);
  await renderWithApp(<DictationButton onTranscript={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", { name: "Speak" }));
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
  await userEvent.click(screen.getByRole("button", { name: "Speak" }));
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
  await userEvent.click(screen.getByRole("button", { name: "Speak" }));
  await userEvent.click(await screen.findByRole("button", { name: "Finish" }));
  await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("Оставить исходные слова"));
  expect(busy.mock.calls).toEqual([[true], [false]]);
});

it("keeps the sound of a failed recognition and sends the same one again", async () => {
  state();
  let warmed = 0;
  server.use(
    http.post("/api/v1/speech/warm", () => {
      warmed += 1;
      return HttpResponse.json({ model }, { status: 202 });
    }),
  );
  answers({ code: "speech_busy" }, { text: "Мысль не пропала" });
  device(microphone, "voice");
  const onTranscript = vi.fn();
  const busy = vi.fn();
  await renderWithApp(<DictationButton onTranscript={onTranscript} onBusyChange={busy} />);
  await dictate();
  const line = await screen.findByText("Not recognised");
  expect(line).toHaveAttribute("data-tip", en.speech.errors.speech_busy);
  expect(line.closest(".dictation")).not.toHaveAttribute("data-busy");
  expect(screen.getByRole("button", { name: "Speak" })).toBeDisabled();
  // the field is free while the sound waits
  expect(busy.mock.calls).toEqual([[true], [false]]);
  await waitFor(() => expect(warmed).toBe(1));
  await userEvent.click(screen.getByRole("button", { name: "Again" }));
  await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("Мысль не пропала"));
  expect(recognised).toHaveLength(2);
  expect(recognised[1]).toBe(recognised[0]);
  expect(busy.mock.calls).toEqual([[true], [false], [true], [false]]);
  expect(screen.queryByText("Not recognised")).toBeNull();
});

it("lets the kept sound go on Cancel, and keeps nothing when nothing was recorded", async () => {
  state();
  answers({ code: "speech_busy" }, { code: "speech_busy" });
  device(microphone, "voice");
  await renderWithApp(<DictationButton onTranscript={vi.fn()} />);
  await dictate();
  await screen.findByText("Not recognised");
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("button", { name: "Again" })).toBeNull();
  device(microphone);
  await dictate();
  expect(await screen.findByText(en.speech.errors.speech_busy)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Again" })).toBeNull();
});

it("recognises what was said before the recording broke", async () => {
  state();
  answers({ text: "До обрыва" });
  device(microphone, "voice");
  const onTranscript = vi.fn();
  await renderWithApp(<DictationButton onTranscript={onTranscript} />);
  await userEvent.click(screen.getByRole("button", { name: "Speak" }));
  const mic = await screen.findByRole("button", { name: "Finish" });
  expect(mic.closest(".dictation")).toHaveAttribute("data-busy");
  await act(async () => {
    made?.onerror?.();
    made?.stop();
  });
  await waitFor(() => expect(onTranscript).toHaveBeenCalledWith("До обрыва"));
  // the words after it were not recorded: the person is told
  expect(await screen.findByText(en.speech.errors.speech_recording_failed)).toBeInTheDocument();
});

it("asks for the words while the person speaks as a part, and for the last ones without it", async () => {
  const asked: string[] = [];
  server.use(
    http.post("/api/v1/speech/transcribe", ({ request }) => {
      asked.push(new URL(request.url).search);
      return HttpResponse.json({ text: "", language: "ru" });
    }),
  );
  const { signal } = new AbortController();
  await transcribe(new Blob(), signal, true);
  await transcribe(new Blob(), signal);
  expect(asked).toEqual(["?part=1", ""]);
});

it("keeps the language list without a fault when a background read fails", async () => {
  state();
  const { client } = await renderWithApp(<SpeechSection />);
  const button = await screen.findByRole("button", { name: /Speech language$/ });
  const row = within(button.closest(".settings__row") as HTMLElement);
  server.use(http.get("/api/v1/speech", () => problem(503, "speech_unavailable")));
  await act(() => client.refetchQueries({ queryKey: speechSettings.queryKey }));
  expect(client.getQueryState(speechSettings.queryKey)?.status).toBe("error");
  expect(selectTrigger("Speech language")).toHaveTextContent("Automatic");
  await userEvent.click(button);
  expect(await screen.findByRole("option", { name: "English" })).toBeVisible();
  expect(row.queryByRole("alert", { hidden: true })).toBeNull();
});

it("keeps a refused language on the old choice with the fault under its row", async () => {
  state();
  server.use(http.put("/api/v1/speech", () => problem(422, "speech_settings_invalid")));
  await renderWithApp(<SpeechSection />);
  const button = await screen.findByRole("button", { name: /Speech language$/ });
  await chooseValue(userEvent.setup(), "Speech language", "ru");
  const row = within(button.closest(".settings__row") as HTMLElement);
  expect(await row.findByRole("alert")).toHaveTextContent(en.speech.errors.speech_settings_invalid);
  expect(selectTrigger("Speech language")).toHaveTextContent("Automatic");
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
  await screen.findByRole("button", { name: /Speech language$/ });
  await chooseValue(userEvent.setup(), "Speech language", "ru");
  await waitFor(() => expect(selectTrigger("Speech language")).toHaveTextContent("Русский"));
  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  const field = await screen.findByRole("textbox", { name: "Link" });
  await userEvent.type(field, "other/voice");
  const modal = within(field.closest('[role="dialog"]') as HTMLElement);
  await userEvent.click(modal.getByRole("button", { name: "Check" }));
  expect(await modal.findByText(/1.5 GB/)).toHaveTextContent("84 GB free");
  expect(modal.getByText("Russian not listed")).toBeInTheDocument();
  expect(modal.getByText("No licence given")).toBeInTheDocument();
  expect(models).toEqual([]);
  await userEvent.click(modal.getByRole("button", { name: "Download" }));
  await waitFor(() => expect(models).toEqual(["https://huggingface.co/other/voice"]));
});

it("can cancel a link check before the site answers", async () => {
  let release: () => void = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const checking = vi.fn();
  server.use(
    http.post("/api/v1/speech/models/check", async () => {
      checking();
      await wait;
      return HttpResponse.error();
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<SpeechSection />);
  await user.click(await screen.findByRole("button", { name: "Add" }));
  const modal = within(await screen.findByRole("dialog", { name: "Another model" }));
  const link = modal.getByRole("textbox", { name: "Link" });
  try {
    await user.type(link, "sample/voice{Enter}");
    await waitFor(() => expect(checking).toHaveBeenCalledOnce());
    expect(link).toHaveAttribute("readonly");
    expect(modal.getByRole("status")).toHaveTextContent("Checking how it hears");
    expect(modal.queryByRole("button", { name: "Check" })).toBeNull();
    await user.click(modal.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  } finally {
    release();
  }
});

it("refuses a link in the field and asks before stopping a download on Escape", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SpeechSection />);
  await user.click(await screen.findByRole("button", { name: "Add" }));
  const modal = within(await screen.findByRole("dialog", { name: "Another model" }));
  const link = modal.getByRole("textbox", { name: "Link" });
  await user.type(link, "sample/no-tokenizer{Enter}");
  expect(await modal.findByRole("alert")).toHaveTextContent("Does not fit: no tokenizer.json.");
  expect(modal.queryByRole("button", { name: "Download" })).toBeNull();
  await user.clear(link);
  await user.type(link, "sample/voice{Enter}");
  await user.click(await modal.findByRole("button", { name: "Download" }));
  await modal.findByRole("progressbar");
  await user.keyboard("{Escape}");
  expect(await modal.findByRole("alert")).toHaveTextContent("Stop the download?");
  expect(modal.getByRole("button", { name: "Back" })).toHaveFocus();
  await user.click(modal.getByRole("button", { name: "Stop" }));
  expect(await modal.findByRole("button", { name: "Download" })).toBeVisible();
  expect(modal.queryByRole("progressbar")).toBeNull();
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
  const list = await screen.findByRole("list", { name: "Model" });
  const [tiny, base] = within(list).getAllByRole("listitem") as [HTMLElement, HTMLElement];
  expect(within(base).getByRole("alert")).toHaveTextContent(en.speech.errors.speech_download_failed);
  expect(within(base).getByRole("button")).toHaveAccessibleName("Try again");
  expect(within(tiny).queryByRole("alert")).toBeNull();
});

it("a model named by hand that did not download keeps a row with the reason and «Try again»", async () => {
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
  await userEvent.click(row.getByRole("button", { name: "Try again" }));
  expect(await row.findByRole("status")).toHaveTextContent("Downloading…");
  expect(row.queryByRole("alert")).toBeNull();
});

it("stops a download from the model row without changing the chosen model", async () => {
  state({
    ...initial,
    downloading: "new",
    download: { model: "new", label: "New", bytes: 612e6, total: 1620e6, phase: "downloading" },
  });
  server.use(http.post("/api/v1/speech/models/cancel", () => HttpResponse.json(initial)));
  await renderWithApp(<SpeechSection />);
  expect(await screen.findByRole("progressbar")).toHaveAttribute("value", String(612e6));
  await userEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
  expect(screen.getByText("Chosen")).toBeInTheDocument();
});

async function refusedRemoval() {
  const user = userEvent.setup();
  state({ ...initial, model: null });
  const removing = vi.fn();
  let release: () => void = () => {};
  server.use(
    http.post("/api/v1/speech/models/remove", async () => {
      removing();
      await new Promise<void>((done) => {
        release = done;
      });
      return problem(409, "speech_busy");
    }),
  );
  const { client } = await renderWithApp(
    <>
      <SpeechSection />
      <SettingsMessage />
    </>,
  );
  await user.click(await screen.findByRole("button", { name: /, Whisper Tiny$/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove from this computer" }));
  await screen.findByRole("button", { name: "Undo" });
  expect(screen.queryByText("Whisper Tiny")).toBeNull();
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
  try {
    await waitFor(() => expect(removing).toHaveBeenCalledOnce());
    expect(screen.queryByText("Whisper Tiny")).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose" })).toBeNull();
  } finally {
    release();
  }
  const row = (await screen.findByText("Whisper Tiny")).closest("li") as HTMLElement;
  expect(within(row).getByRole("alert")).toHaveTextContent(en.speech.errors.speech_busy);
  return { client, user, row: within(row) };
}

it("keeps a removal hidden until refused and clears the refusal when the model is chosen", async () => {
  const { row, user } = await refusedRemoval();
  server.use(http.put("/api/v1/speech", () => HttpResponse.json(initial)));
  await user.click(row.getByRole("button", { name: "Choose" }));
  expect(await row.findByText("Chosen")).toBeInTheDocument();
  expect(row.queryByRole("alert")).toBeNull();
});

it("forgets a removal fault when the service reports the files gone", async () => {
  const { client, row } = await refusedRemoval();
  const models = initial.models.map((m) => ({ ...m, installed: false }));
  state({ ...initial, model: null, models });
  await act(() => client.refetchQueries({ queryKey: speechSettings.queryKey }));
  expect(await row.findByRole("button", { name: "Download" })).toBeEnabled();
  expect(row.queryByRole("alert")).toBeNull();

  state({ ...initial, model: null });
  await act(() => client.refetchQueries({ queryKey: speechSettings.queryKey }));
  expect(await row.findByRole("button", { name: "Choose" })).toBeEnabled();
  expect(row.queryByRole("alert")).toBeNull();
});

it("can remove the only model and undo the choice before deleting files", async () => {
  const choices: (string | null)[] = [];
  state();
  server.use(
    http.put("/api/v1/speech", async ({ request }) => {
      const body = (await request.json()) as { model: string | null };
      choices.push(body.model);
      return HttpResponse.json({ ...initial, ...body });
    }),
  );
  await renderWithApp(
    <>
      <SpeechSection />
      <SettingsMessage />
    </>,
  );
  await userEvent.click(await screen.findByRole("button", { name: /, Whisper Tiny$/ }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from this computer" }));
  expect(await screen.findByRole("button", { name: /Instead$/ })).toHaveTextContent("No dictation");
  await userEvent.click(screen.getByRole("button", { name: "Delete" }));
  await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(choices).toEqual([null, model]));
  expect(await screen.findByText("Chosen")).toBeInTheDocument();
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
    await userEvent.click(screen.getByRole("button", { name: "Speak" }));
    const finish = await screen.findByRole("button", { name: "Finish" });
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
  await userEvent.click(screen.getByRole("button", { name: "Speak" }));
  await screen.findByRole("button", { name: "Finish" });
  expect(crystalSignals.get().dictating).toBe(true);
  await userEvent.click(screen.getByRole("button", { name: "Finish" }));
  await waitFor(() => expect(crystalSignals.get()).toMatchObject({ dictating: false, level: 0 }));
});
