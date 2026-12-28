// «Диктовка» on the sample: the three offered models, one chosen; a pasted link gives the facts or a refusal. The
// other states of the page (no model yet, a download under way, a failed one) are set by resetSpeech.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";

type Speech = components["schemas"]["SpeechSettings"];
type Row = Speech["models"][number];
type Facts = components["schemas"]["SpeechModelFacts"];

const offer = (id: string, label: string, name: Row["name"], size_mb: number): Row => ({
  id,
  label,
  name,
  size_mb,
  installed: false,
});
const BASE = offer("Systran/faster-whisper-base", "Whisper Base", "fast", 148);
const SMALL = offer("Systran/faster-whisper-small", "Whisper Small", "normal", 486);
const TURBO = offer("dropbox-dash/faster-whisper-large-v3-turbo", "Whisper Large v3 Turbo", "exact", 1620);

const MEDIUM: Facts = {
  id: "Systran/faster-whisper-medium",
  link: "https://huggingface.co/Systran/faster-whisper-medium",
  label: "Whisper Medium",
  bytes: 1_530_000_000,
  license: "MIT",
  languages: ["en", "de", "ru", "uk"],
  russian: true,
  free: 84_000_000_000,
  heavy: false,
  installed: false,
};

const EMPTY: Speech = {
  model: null,
  language: "auto",
  runtime: true,
  downloading: null,
  download: null,
  failure: null,
  models: [BASE, SMALL, TURBO],
};
const under = (id: string, label: string, bytes: number, total: number): Partial<Speech> => ({
  downloading: id,
  download: { model: id, label, phase: "downloading", bytes, total },
});
const STATES = {
  usual: {
    model: SMALL.id,
    language: "ru",
    models: [{ ...BASE, installed: true }, { ...SMALL, installed: true }, TURBO],
  },
  empty: {},
  waiting: under(MEDIUM.id, MEDIUM.label, 612_000_000, MEDIUM.bytes),
  failed: { failure: { model: MEDIUM.id, label: MEDIUM.label, code: "speech_download_damaged" } },
} satisfies Record<string, Partial<Speech>>;

let st: Speech = EMPTY;
/** The model whose download was started here: it moves a quarter with every look. */
let coming: Row | null = null;
export function resetSpeech(state: keyof typeof STATES = "usual") {
  st = { ...EMPTY, ...STATES[state] };
  coming = null;
}
resetSpeech();

const refused = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail: code, ...extra },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** What the service answers to a link: the first pattern that fits. Any other link is a model that fits. */
const REFUSALS: [RegExp, number, string, Record<string, unknown>?][] = [
  [/^http:|^https:\/\/(?!(huggingface\.co|hf\.co|github\.com)\/)|^[^/]*$/, 422, "speech_model_id"],
  [/whisper\.cpp|ggml|gguf/, 422, "speech_model_ggml"],
  [/openai\//, 422, "speech_model_original"],
  [/\.en\b/, 422, "speech_model_english"],
  [/no-tokenizer/, 422, "speech_model_file", { file: "tokenizer.json" }],
  [/closed/, 422, "speech_model_closed"],
  [/several/, 422, "speech_model_many"],
  [/missing/, 404, "speech_page_missing"],
  [/huge/, 409, "speech_no_space", { needed: 1_600_000_000, free: 900_000_000 }],
  [/offline/, 503, "speech_offline"],
  [/github\.com|datasets\//, 422, "speech_model_none"],
];

/** The facts of a link: of the sample, or of a model whose author told nothing about it. */
function look(link: string): Facts {
  const id = link.trim().replace(/^(https:\/\/)?(huggingface\.co|hf\.co)\//, "");
  if (id === MEDIUM.id) return MEDIUM;
  const label = (id.split("/")[1] ?? id).replace(/^faster-/, "").replaceAll("-", " ");
  const silent = { license: null, languages: [], russian: false, heavy: true };
  return { ...MEDIUM, ...silent, id, link: `https://huggingface.co/${id}`, label };
}

/** The end of a download: the first model becomes the chosen one, like in the service. */
function finish(row: Row) {
  const others = st.models.filter((m) => m.id !== row.id);
  const models = row.name ? st.models.map((m) => (m.id === row.id ? row : m)) : [...others, row];
  st = { ...st, models, downloading: null, download: null, model: st.model ?? row.id };
  coming = null;
}

export const handlersSpeech = [
  http.get("/api/v1/speech", () => {
    const got = st.download;
    if (coming && got) {
      const total = got.total ?? 0;
      if (got.bytes >= total) finish(coming);
      else st = { ...st, download: { ...got, bytes: Math.min(total, got.bytes + Math.ceil(total / 4)) } };
    }
    return HttpResponse.json(st);
  }),
  http.put("/api/v1/speech", async ({ request }) => {
    const body = (await request.json()) as { model?: string | null; language?: Speech["language"] };
    if (body.model != null && !st.models.some((m) => m.id === body.model && m.installed))
      return refused(409, "speech_model_missing");
    st = { ...st, ...body };
    return HttpResponse.json(st);
  }),
  http.post("/api/v1/speech/warm", () =>
    st.model ? HttpResponse.json({ model: st.model }, { status: 202 }) : refused(409, "speech_model_missing"),
  ),
  http.post("/api/v1/speech/models/check", async ({ request }) => {
    const { link } = (await request.json()) as { link: string };
    const no = REFUSALS.find(([pattern]) => pattern.test(link.trim()));
    if (no) return refused(no[1], no[2], no[3]);
    const facts = look(link);
    return HttpResponse.json({
      ...facts,
      installed: st.models.some((m) => m.id === facts.id && m.installed),
    });
  }),
  http.post("/api/v1/speech/models", async ({ request }) => {
    const { model } = (await request.json()) as { model: string };
    const facts = look(model);
    const row = st.models.find((m) => m.id === facts.id);
    if (row?.installed || st.downloading === facts.id) return HttpResponse.json(st, { status: 202 });
    if (st.download) return refused(409, "speech_download_busy");
    const size_mb = row?.size_mb ?? Math.round(facts.bytes / 1e6);
    const label = row?.label ?? facts.label;
    coming = { id: facts.id, label, name: row?.name ?? null, size_mb, installed: true };
    st = { ...st, failure: null, ...under(facts.id, label, 0, size_mb * 1_000_000) };
    return HttpResponse.json(st, { status: 202 });
  }),
  http.post("/api/v1/speech/models/cancel", () => {
    coming = null;
    st = { ...st, downloading: null, download: null };
    return HttpResponse.json(st);
  }),
  http.post("/api/v1/speech/models/remove", async ({ request }) => {
    const { model } = (await request.json()) as { model: string };
    if (st.model === model) return refused(409, "speech_model_chosen");
    const left = st.models.filter((m) => m.name || m.id !== model);
    st = { ...st, models: left.map((m) => (m.id === model ? { ...m, installed: false } : m)) };
    return HttpResponse.json(st);
  }),
];
