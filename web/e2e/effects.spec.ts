import { expect, test } from "@playwright/test";

// Motion effects in the built app (projects «effects-webgl» and «effects-no-webgl» in playwright.config.ts): with
// WebGL2 the ring and the save wave draw; without it the same moments use the static forms. Capture, dictation and
// chat work the same in both, and no effect throws into the page.

/** The page's fetch, wrapped before the app starts: the crystal's owner, dictation set up, a connected Catalyst
 * that never answers; and a microphone made of a 220 Hz tone. */
function fakeServices() {
  const real = window.fetch.bind(window);
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  const agent = {
    slot: "linker",
    connected: true,
    client: "claude-code",
    model: "opus",
    source: "settings",
    available: true,
    reason: null,
  };
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const path = url.pathname;
    if (path.endsWith("/api/v1/session")) {
      const response = await real(input, init);
      return json({ ...(await response.json()), owner: true, can_write: true });
    }
    if (path.endsWith("/api/v1/speech") && method === "GET")
      return json({
        model: "tiny",
        language: "auto",
        runtime: true,
        downloading: null,
        download: null,
        failure: null,
        models: [{ id: "tiny", label: "Tiny", name: null, installed: true, size_mb: 78 }],
      });
    if (path.endsWith("/api/v1/speech/transcribe")) return json({ text: "Проверить мачту", language: "ru" });
    if (path.endsWith("/api/v1/chat/agents") && method === "GET")
      return json({
        enabled: true,
        paused: false,
        independent_review: false,
        activity: { state: "idle", reason: null },
        agents: [agent, { ...agent, slot: "reviewer", connected: false, available: false }],
      });
    if (path.includes("/api/v1/chat/conversations/"))
      return method === "POST" ? new Promise<Response>(() => {}) : json({ thread: null, turns: [] });
    return real(input, init);
  };
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.5;
    osc.connect(gain);
    const dest = ctx.createMediaStreamDestination();
    gain.connect(dest);
    osc.start();
    return dest.stream;
  };
}

test.beforeEach(async ({ page }) => {
  // the built app is served on its own origin, which the shared Russian profile does not cover
  await page.addInitScript(() => {
    localStorage.setItem("amemo.locale", "ru");
    // CI draws WebGL in software (SwiftShader), where the app leaves the save wave out; run it anyway here
    localStorage.setItem("amemo.effects.anygl", "1");
  });
  await page.addInitScript(fakeServices);
});

test("dictation, saving and Catalyst work, with the effects or their static forms", async ({
  page,
}, info) => {
  const webgl = info.project.name === "effects-webgl";
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("./");
  const field = page.locator("textarea[data-home-input]");
  await expect(field).toBeVisible();
  expect(await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"))).toBe(webgl);

  // dictation: the card turns into the scene (the spectrum is 2D; voice-ring needs WebGL2, else a plain ring)
  const card = page.locator(".thought-composer");
  await field.fill("Утром");
  const before = await card.boundingBox();
  await page.getByRole("button", { name: "Сказать" }).click();
  await expect(card).toHaveAttribute("data-scene", "");
  await expect(page.locator(".fx-scene__canvas")).toBeVisible();
  await expect(page.locator(".fx-scene__ring canvas")).toHaveCount(webgl ? 1 : 0);
  await expect(page.locator(".fx-voice")).toHaveAttribute("data-state", "speaking");
  const words = card.locator(".fx-scene__text");
  await expect(words).toHaveText("Утром Проверить мачту", { timeout: 8000 });
  await expect(field).toHaveValue("Утром");
  await expect(card.locator(".fx-meter")).toBeVisible();
  const line = await words.boundingBox();
  const mic = await card.locator(".dictation__mic").boundingBox();
  const send = await card.locator(".field-row__send").boundingBox();
  if (!line || !mic || !send || !before) throw new Error("no dictation field");
  expect(line.y + line.height).toBeLessThan(mic.y);
  expect(line.width).toBeGreaterThan(before.width - 48);
  expect(mic.x - before.x).toBeCloseTo(before.x + before.width - send.x - send.width, 0);
  expect(await card.boundingBox()).toEqual(before);
  await page.getByRole("button", { name: "Закончить" }).click();
  await expect(field).toHaveValue("Утром Проверить мачту");
  await expect(page.locator(".fx-scene")).toHaveCount(0);
  await expect(card).not.toHaveAttribute("data-scene");

  // saving: the record is saved first; the wave only with WebGL2; the next thought types at once
  await page.locator(".thought-composer .field-row__send").click();
  await expect(page.locator(".capture-receipt")).toBeVisible();
  if (webgl) await expect(page.locator("main > canvas")).toHaveCount(1);
  else {
    await expect(page.locator(".capture-flight")).toHaveCount(1);
    await expect(page.locator("main > canvas")).toHaveCount(0);
  }
  await field.pressSequentially("Следующая");
  await expect(field).toHaveValue("Следующая");
  // the wave goes away on its own
  await expect(page.locator("main > canvas")).toHaveCount(0, { timeout: 15000 });

  // Catalyst: one figure under the question, it turns as an outline and needs no canvas
  await page.locator(".sidebar__keeper").click();
  const panel = page.locator("#agent-chat-panel");
  await panel.getByRole("textbox").fill("Что с мачтой?");
  await panel.getByRole("textbox").press("Enter");
  await expect(panel.getByText("Думает…")).toBeVisible();
  await expect(panel.locator(".cr")).toHaveCount(1);
  await expect(panel.locator(".cr")).toHaveAttribute("data-state", "thinking");
  await expect(panel.locator("canvas")).toHaveCount(0);

  expect(errors).toEqual([]);
});

test("Esc stops dictation from the scene", async ({ page }) => {
  await page.goto("./");
  await page.getByRole("button", { name: "Сказать" }).click();
  await expect(page.locator(".fx-scene")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("textarea[data-home-input]")).toHaveValue(/Проверить мачту/);
});

test("«Выключены» leaves only the static forms", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("amemo.effects", "off"));
  // a second own crystal: its name stands in the row, where the words of dictation go
  await page.addInitScript(() => {
    const before = window.fetch;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const answer = await before(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (!url.pathname.endsWith("/api/v1/crystals") || !answer.ok) return answer;
      const body = await answer.json();
      const second = {
        ...body.crystals[0],
        id: "00000000-0000-4000-8000-0000000000c2",
        name: "Стройка",
        purpose: null,
      };
      return new Response(JSON.stringify({ ...body, crystals: [...body.crystals, second] }), {
        headers: { "Content-Type": "application/json" },
      });
    };
  });
  await page.goto("./");
  const card = page.locator(".thought-composer");
  await expect(card.locator(".crystal-target")).toBeVisible();
  const before = await card.boundingBox();
  await page.getByRole("button", { name: "Сказать" }).click();
  await expect(page.locator(".fx-voice")).toHaveAttribute("data-fx", "meter");
  await expect(page.locator(".fx-scene")).toHaveCount(0);
  // nothing in the row changes its place
  await expect(card.locator(".crystal-target")).toBeHidden();
  expect((await card.boundingBox())?.height).toBe(before?.height);
  await page.getByRole("button", { name: "Закончить" }).click();
  await page.locator(".thought-composer .field-row__send").click();
  await expect(page.locator(".capture-receipt")).toBeVisible();
  await expect(page.locator("main > canvas")).toHaveCount(0);
  await page.locator(".sidebar__keeper").click();
  const panel = page.locator("#agent-chat-panel");
  await panel.getByRole("textbox").fill("Что с мачтой?");
  await panel.getByRole("textbox").press("Enter");
  await expect(panel.getByText("Думает…")).toBeVisible();
  await expect(panel.locator(".cr svg")).toBeVisible();
  await expect(panel.locator("canvas")).toHaveCount(0);
});
