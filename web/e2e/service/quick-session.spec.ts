import { expect, type Page, test } from "@playwright/test";

// the button stands in the head of a window without the column (a wide one has «Запись» there)
test.use({ viewport: { width: 900, height: 720 } });
const head = (page: Page) =>
  page.getByRole("banner").getByRole("button", { name: /^(Quick note|Быстрая запись)$/ });

for (const opener of ["Ctrl+N", "header button"]) {
  test(`early quick capture from ${opener} waits for the person session`, async ({ page }) => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let handshakes = 0;
    let submissions = 0;
    await page.route("**/api/v1/session", async (route) => {
      handshakes++;
      await hold;
      await route.continue();
    });
    page.on("request", (req) => {
      if (req.url().endsWith("/api/v1/submit")) submissions++;
    });
    await page.goto("./changes");
    const write = head(page);
    await expect(write).toBeVisible();
    await expect.poll(() => handshakes).toBe(1);
    await page.context().clearCookies();
    const text = `Synthetic early capture from ${opener}\n\nSecond line`;
    const sheet = page.getByRole("dialog");
    const stored = () =>
      page.evaluate(() =>
        Object.keys(localStorage)
          .filter((key) => key.startsWith("amemo.capture:"))
          .map((key) => JSON.parse(localStorage.getItem(key) ?? "null")),
      );
    try {
      if (opener === "Ctrl+N") await page.keyboard.press("Control+n");
      else await write.click();
      await sheet.getByRole("textbox").fill(text);
      const [draft] = await stored();
      if (opener === "Ctrl+N") await sheet.getByRole("button", { name: /^(Remember|Запомнить)$/ }).click();
      else await page.keyboard.press("Control+Enter");
      expect(await stored()).toEqual([draft]);
      await expect(sheet.getByRole("textbox")).toHaveJSProperty("readOnly", true);
      expect({ handshakes, submissions }).toEqual({ handshakes: 1, submissions: 0 });
      const submitted = page.waitForResponse((response) => response.url().endsWith("/api/v1/submit"));
      release();
      const response = await submitted;
      expect(response.status()).toBe(200);
      const [{ ref }] = (await response.json()).records;
      const record = await page.request.get(`/api/v1/records/${ref}`);
      expect(record.ok()).toBe(true);
      const note = await record.json();
      expect(note).toMatchObject({ agent: expect.stringMatching(/^person:/), status: "verified" });
      expect(note.payload.basis).toBe("author");
      expect(Object.values(note.payload.body)).toContain(text);
      await expect(sheet).toHaveCount(0);
      expect(await stored()).toEqual([]);
      expect(submissions).toBe(1);
    } finally {
      release();
    }
  });
}

test("Retry reacquires the session after the service rejects an expired cookie", async ({ page }) => {
  const session = page.waitForResponse((response) => response.url().endsWith("/api/v1/session"));
  await page.goto("./changes");
  await (await session).finished();
  await page.context().clearCookies();
  await head(page).click();
  const sheet = page.getByRole("dialog");
  const text = "Synthetic note after session expiry";
  await sheet.getByRole("textbox").fill(text);
  const submitResponse = () => page.waitForResponse((response) => response.url().endsWith("/api/v1/submit"));
  const first = submitResponse();
  await page.keyboard.press("Control+Enter");
  const rejected = await first;
  expect(rejected.status()).toBe(422);
  expect((await rejected.json()).issues).toContainEqual(
    expect.objectContaining({ code: "basis_author_model" }),
  );
  await expect(sheet.getByRole("alert").filter({ hasText: /Only a person|только человек/i })).toBeVisible();
  await expect(sheet.getByRole("textbox")).toHaveValue(text);
  const retry = submitResponse();
  await sheet.getByRole("button", { name: /^(Remember|Запомнить)$/ }).click();
  const accepted = await retry;
  expect(accepted.status()).toBe(200);
  const [{ ref }] = (await accepted.json()).records;
  const record = await page.request.get(`/api/v1/records/${ref}`);
  expect(await record.json()).toMatchObject({ agent: expect.stringMatching(/^person:/), status: "verified" });
});

test("a window that outlived a restart of the service still writes as the person", async ({ page }) => {
  const opened = page.waitForResponse((response) => response.url().endsWith("/api/v1/session"));
  await page.goto("./changes");
  await (await opened).finished();
  const jar = page.context();
  const own = (await jar.cookies()).find((cookie) => cookie.name === "amemo_session");
  if (!own) throw new Error("the page has no cookie of the person");
  await jar.addCookies([{ ...own, value: "of-an-earlier-start" }]);
  await head(page).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("textbox").fill("Synthetic thought of a window left open overnight");
  const taken = page.waitForResponse(
    (response) => response.url().endsWith("/api/v1/submit") && response.status() === 200,
  );
  await page.keyboard.press("Control+Enter");
  const [{ ref }] = (await (await taken).json()).records;
  await expect(sheet).toHaveCount(0);
  const record = await page.request.get(`/api/v1/records/${ref}`);
  expect(await record.json()).toMatchObject({ agent: expect.stringMatching(/^person:/), status: "verified" });
});
