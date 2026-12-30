import { queryOptions } from "@tanstack/react-query";
import { auth, authHeaders } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError, problemFromResponse } from "../../api/errors";
import { ownFetch } from "../../api/renew";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";

export type SpeechSettings = components["schemas"]["SpeechSettings"];
export type SpeechModelFacts = components["schemas"]["SpeechModelFacts"];
export const hasSpeech = (me?: components["schemas"]["Session"]) =>
  !!me?.owner && !me.role && !me.off?.includes("speech");
export const speechSettings = queryOptions({
  queryKey: ["speech-settings"],
  queryFn: async ({ signal }) => data(await api.GET("/speech", { signal })),
});
export const setSpeech = async (body: { model?: string | null; language?: SpeechSettings["language"] }) =>
  data(await api.PUT("/speech", { body }));
/** The facts of a pasted link before a download: size, licence, languages. A refusal comes as ApiError. */
export const checkSpeech = async (link: string) =>
  data(await api.POST("/speech/models/check", { body: { link } }));
/** An id of the list, or `link` of the facts: then exactly what was shown is downloaded. */
export const installSpeech = async (model: string) =>
  data(await api.POST("/speech/models", { body: { model } }));
export const cancelSpeech = async () => data(await api.POST("/speech/models/cancel"));
export const removeSpeech = async (model: string) =>
  data(await api.POST("/speech/models/remove", { body: { model }, keepalive: true }));

/** The model goes into memory while the person speaks. */
export const warmSpeech = async () => data(await api.POST("/speech/warm"));

/** `part`: the words while the person speaks; the service refuses them when the model is needed for the last ones. */
export async function transcribe(wav: Blob, signal: AbortSignal, part = false): Promise<string> {
  const response = await ownFetch(`/api/v1/speech/transcribe${part ? "?part=1" : ""}`, {
    method: "POST",
    signal,
    headers: { ...authHeaders(), "Content-Type": "audio/wav" },
    body: wav,
    credentials: "same-origin",
  });
  if (response.status === 401) auth.require();
  if (!response.ok) throw await problemFromResponse(response);
  return (await response.json()).text;
}

export const errorCode = (error: unknown) =>
  error instanceof ApiError && (error.code?.startsWith("speech_") || error.code === "session_old")
    ? error.code
    : error instanceof ApiError && error.status === 403
      ? "speech_forbidden"
      : "speech_unavailable";

/** The size of a model as its page writes it, in decimal units: «1,6 ГБ», «486 МБ». */
export function modelSize(bytes: number, lang: string): string {
  const big = bytes >= 1e9;
  return new Intl.NumberFormat(lang, {
    style: "unit",
    unit: big ? "gigabyte" : "megabyte",
    maximumFractionDigits: big ? 1 : 0,
  }).format(bytes / (big ? 1e9 : 1e6));
}

/** A refusal in words, with the file it names or the room it asks for: `failure` of the settings, or an answer. */
export function speechWords(code: string, more: { file?: unknown; needed?: unknown; free?: unknown } = {}) {
  const size = (bytes: unknown) => (typeof bytes === "number" ? modelSize(bytes, i18n.language) : "");
  return i18n.t(`speech.errors.${code}`, {
    file: String(more.file ?? ""),
    needed: size(more.needed),
    free: size(more.free),
  });
}
export const refusalWords = (error: unknown) =>
  speechWords(errorCode(error), error instanceof ApiError ? error.extra : {});
