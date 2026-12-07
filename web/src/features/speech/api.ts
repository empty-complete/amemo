import { queryOptions } from "@tanstack/react-query";
import { auth, authHeaders } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError, problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";

export type SpeechSettings = components["schemas"]["SpeechSettings"];
export const speechSettings = queryOptions({
  queryKey: ["speech-settings"],
  queryFn: async () => data(await api.GET("/speech")),
});
export const setSpeech = async (body: { model?: string; language?: SpeechSettings["language"] }) =>
  data(await api.PUT("/speech", { body }));
export const installSpeech = async (model: string) =>
  data(await api.POST("/speech/models", { body: { model } }));

export async function transcribe(wav: Blob, signal: AbortSignal): Promise<string> {
  const response = await fetch("/api/v1/speech/transcribe", {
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
  error instanceof ApiError && error.code?.startsWith("speech_")
    ? error.code
    : error instanceof ApiError && error.status === 403
      ? "speech_forbidden"
      : "speech_unavailable";
