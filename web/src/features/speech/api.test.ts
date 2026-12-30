import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { changeLocale } from "../../app/i18n";
import { resetSpeech } from "../../mocks/speech";
import {
  cancelSpeech,
  checkSpeech,
  installSpeech,
  refusalWords,
  removeSpeech,
  setSpeech,
  speechWords,
} from "./api";

const settings = async () => data(await api.GET("/speech"));
/** Without the no-break spaces that keep a unit beside its number. */
const plain = (text: string) => text.replace(/\s/g, " ");
const refusal = async (link: string) => plain(String(await checkSpeech(link).catch(refusalWords)));

test("a pasted model: the facts, the download, the choice, the removal", async () => {
  const facts = await checkSpeech("huggingface.co/Systran/faster-whisper-medium");
  expect(facts).toMatchObject({ label: "Whisper Medium", license: "MIT", russian: true, installed: false });
  expect((await installSpeech(facts.link)).download).toMatchObject({ bytes: 0, phase: "downloading" });
  const second = installSpeech("dropbox-dash/faster-whisper-large-v3-turbo").catch(refusalWords);
  expect(await second).toBe("Сейчас скачивается другая модель.");
  let now = await settings();
  while (now.download) now = await settings();
  expect(now.models.find((m) => m.id === facts.id)).toMatchObject({ installed: true, name: null });
  expect((await checkSpeech(facts.link)).installed).toBe(true);

  await setSpeech({ model: facts.id });
  expect(await removeSpeech(facts.id).catch(refusalWords)).toBe("Сначала выберите другую модель.");
  await setSpeech({ model: "Systran/faster-whisper-base" });
  expect((await removeSpeech(facts.id)).models.map((m) => m.id)).not.toContain(facts.id);
});

test("the other states of the page keep the contract, and a download can be stopped", async () => {
  resetSpeech("empty");
  expect((await settings()).models.some((m) => m.installed)).toBe(false);
  resetSpeech("failed");
  const { failure } = await settings();
  expect(speechWords(failure?.code ?? "", failure ?? {})).toBe("Файл пришёл повреждённым. Скачайте ещё раз.");
  resetSpeech("waiting");
  expect((await settings()).download).toMatchObject({ label: "Whisper Medium", total: 1_530_000_000 });
  expect((await cancelSpeech()).download).toBeNull();
});

test("a link that does not fit is refused in words, with the file or the sizes it names", async () => {
  expect(await refusal("https://example.org/a/b")).toBe("Нужна ссылка на модель с Hugging Face или GitHub.");
  expect(await refusal("someone/no-tokenizer")).toBe("Не подходит: нет файла tokenizer.json.");
  expect(refusalWords(new ApiError(403, "", undefined, "session_old"))).toBe("Окно устарело.");
  expect(await refusal("someone/huge")).toBe("Не хватает места: нужно 1,6 ГБ, свободно 900 МБ.");
  await changeLocale("en");
  try {
    expect(await refusal("someone/huge")).toBe("Not enough space: 1.6 GB needed, 900 MB free.");
    expect(await refusal("ggerganov/whisper.cpp")).toMatch(/^Does not fit: a whisper\.cpp file/);
  } finally {
    await changeLocale("ru");
  }
});
