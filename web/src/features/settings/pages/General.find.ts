import { byTouch } from "../../field/keys";
import { SpeechLanguage } from "../../speech/SpeechSection";
import { AutoResult } from "../../updates/UpdatesSection";
import { SearchResult } from "../SearchRows";
import { MapRecord } from "./GeneralPage";
import type { SearchRow } from "./index";

export const find: SearchRow[] = [
  { id: "keys", at: "general/keys", hidden: byTouch },
  { id: "map.record", at: "general", control: MapRecord },
  { id: "semantic", at: "semantic", result: SearchResult },
  {
    id: "speech-language",
    at: "general/dictation",
    label: "speech.language",
    words: "голос микрофон spoken language microphone",
    control: SpeechLanguage,
  },
  {
    id: "speech-models",
    at: "general/dictation",
    label: "speech.models",
    words: "быстрая обычная точная скачать удалить fast normal exact download remove",
  },
  {
    id: "speech-custom",
    at: "general/dictation",
    label: "speech.custom",
    words: "ссылка голос whisper hugging face github link",
  },
  {
    id: "automatic",
    at: "updates",
    label: "updates.auto",
    words: "обновление update automatically",
    needs: ["updates"],
    result: AutoResult,
  },
];
