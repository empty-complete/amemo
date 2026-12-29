// A spoken change stays on the page. The microphone, transcription and order are all local doubles.
const text = [
  "Перед выходом измерить глубину у причала. Длина троса — 12 м.",
  "До возвращения катера не поднимать груз. Отметить время подъёма в журнале.",
].join("\n\n");
const number = { edits: [{ before: "12", after: "14" }], numbers: ["12 → 14"], negations: [] };
const lost = { edits: [{ before: "не поднимать", after: "поднимать" }], numbers: [], negations: ["lost"] };
const refusal = { edits: [], numbers: [], negations: [] };

export default ({ t, open, shot, find, json, fxSpeech, fxCatalyst }) => {
  const scenes = {};
  for (const state of ["listening", "thinking", "number", "lost", "refusal", "no-model"]) {
    const name = `voice-${state}`;
    scenes[name] = async (page) => {
      await fxSpeech(page);
      await fxCatalyst(page);
      const ref = await find("Проверить крепление мачты");
      const path = `/api/v1/records/${ref}`;
      await page.route(
        (url) => decodeURIComponent(url.pathname) === path,
        async (route) => {
          const view = await (await route.fetch()).json();
          const label = { ru: "Подъём груза" };
          const payload = { kind: "note", label, body: { ru: text }, basis: "author" };
          return json(route, { ...view, payload, marks: [], sources: [] });
        },
      );
      await page.route("**/api/v1/submit", (route) => route.abort());
      if (state === "no-model")
        await page.route("**/api/v1/chat/agents", (route) =>
          json(route, {
            enabled: false,
            paused: false,
            independent_review: false,
            activity: { state: "disconnected", reason: null },
            agents: [],
          }),
        );
      const order = state === "lost" ? "Убери не перед поднимать" : "Замени двенадцать на четырнадцать";
      await page.route(
        (url) => url.pathname.endsWith("/speech/transcribe"),
        (route) => json(route, { text: state === "no-model" ? "" : order, language: "ru" }),
      );
      await page.route(
        (url) => decodeURIComponent(url.pathname) === path + "/spoken",
        (route) => {
          if (state === "thinking") return;
          return json(route, state === "lost" ? lost : state === "number" ? number : refusal);
        },
      );
      // Ending before the browser has a chunk to decode is silence.
      await page.addInitScript(() => {
        const start = MediaRecorder.prototype.start;
        MediaRecorder.prototype.start = function (...args) {
          this.addEventListener("dataavailable", (event) => {
            if (event.data.size) window.__voiceReady = true;
          });
          return start.apply(this, args);
        };
      });
      await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`, 0);
      await page.locator(".rec__text p", { hasText: "Длина троса" }).waitFor();
      await page.keyboard.press("Control+r");
      const strip = page.locator(".voice");
      // without a model only the dictation is left: the page turns to writing, and the strip stands in both a moment
      if (state === "no-model") await page.locator(".bodyedit .cm-content").waitFor();
      await strip.nth(1).waitFor({ state: "detached" });
      await strip.locator(".dictation__mic[aria-pressed=true]").waitFor();
      if (state === "no-model") {
        await strip.getByText(t("voice.insert_prompt")).waitFor();
      } else {
        await strip.locator(".voice__modes").waitFor();
        if (state !== "listening") {
          await page.waitForFunction(() => window.__voiceReady);
          await page.keyboard.press("Enter");
          if (state === "thinking") await strip.getByText(t("voice.editing")).waitFor();
          else if (state === "refusal") await strip.getByText(t("voice.unclear")).waitFor();
          else {
            await page.locator(".voice-preview [data-at]").first().waitFor();
            await strip.getByText(state === "number" ? "12 → 14" : t("voice.lost")).waitFor();
          }
        }
      }
      await shot(page, name);
      await page.keyboard.press("Escape");
    };
  }
  return scenes;
};
