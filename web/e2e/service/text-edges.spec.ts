import { expect, type Locator, type Page, test } from "@playwright/test";

// One text, one place: a decision, a deviation, a question and a note show the same words on one left edge with
// their title — in reading, in the editor and in the versions. The window is wide: a part that is not in the
// column of the page goes to its side and is seen here.
test.use({ viewport: { width: 1680, height: 900 } });

const TEXT = "Ветер рвёт чехол, поэтому снимаем его на зиму.";

// a retry runs on the same service: names of its own
const RUN = Date.now().toString(36);
const words = (label: string) => ({
  label: { ru: `${label} ${RUN}` },
  summary_plain: { ru: `${label} ${RUN}` },
  body: { ru: TEXT },
});

/** The owner's session cookie, granted to a same-origin request; page.request shares the context cookies. */
async function owner(page: Page) {
  await page.waitForLoadState("networkidle");
  const session = await page.request.get("/api/v1/session", { headers: { "Sec-Fetch-Site": "same-origin" } });
  expect((await session.json()).agent).toMatch(/^person:/);
}

async function write(page: Page, payload: Record<string, unknown>, links: Record<string, string>[] = []) {
  const res = await page.request.post("/api/v1/submit", {
    headers: { Origin: new URL(page.url()).origin },
    data: { proposals: [{ target: "atom", payload: { ref: "@n", basis: "author", ...payload } }], links },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()).records[0].ref as string;
}

/** The left edge of an element as the eye takes it: its first letter. */
const edge = (at: Locator) =>
  at.first().evaluate((el) => {
    if (el instanceof HTMLTextAreaElement)
      return el.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(el).paddingLeft);
    const letters = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (letters.nextNode()) {
      if (!letters.currentNode.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(letters.currentNode);
      return range.getBoundingClientRect().left;
    }
    return Number.NaN;
  });

/** The others stand where the first does: no pixel between them. */
async function oneEdge(first: Locator, ...others: Locator[]) {
  const away = async () => {
    const line = await edge(first);
    const at = await Promise.all(others.map(edge));
    return at.map((x) => Math.round(Math.abs(x - line)));
  };
  await expect.poll(away).toEqual(others.map(() => 0));
}

test("the four kinds show one text on one left edge: reading, editor, versions", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("./");
  await owner(page);
  const was = await write(page, { kind: "decision", ...words("Чехол держим весь год") });
  const made = {
    decision: await write(page, { kind: "decision", ...words("Чехол снимаем на зиму") }),
    deviation: await write(
      page,
      {
        kind: "deviation",
        ...words("Чехол сняли раньше"),
        description: { ru: "Сняли в октябре." },
        about: [was],
      },
      [{ rel: "supersedes", src: "@n", dst: was }],
    ),
    question: await write(page, { kind: "question", ...words("Когда снимать чехол?") }),
    note: await write(page, { kind: "note", ...words("Чехол и ветер") }),
  };
  const title = page.locator("h1.rec__title");
  const line = page.locator(".rec__meta");
  const read = page.locator(".rec__text");

  for (const [kind, ref] of Object.entries(made)) {
    await page.goto(`./atom/${ref}`);
    // a deviation has a second text of its own, «Решили»
    await expect(read.locator("p")).toHaveText(kind === "deviation" ? [TEXT, "Сняли в октябре."] : [TEXT]);
    await oneEdge(title, line, read, read.locator("p"));
    const said = await read.innerText();

    await page.getByRole("button", { name: "Править", exact: true }).click();
    const typed = page.locator(".cm--edit .cm-line", { hasText: TEXT });
    await expect(typed).toHaveText(TEXT);
    await oneEdge(page.locator(".title--edit"), typed);

    // a version is read in the same column, with its rows beside it
    await page.goto(`./atom/${ref}?revision=1`);
    await expect(page.getByRole("list", { name: "Версии, новые сверху" })).toBeVisible();
    await expect.poll(() => read.innerText()).toBe(said);
    await oneEdge(title, read, read.locator("p"));
  }

  // the words of the links stand there too
  await write(page, { kind: "decision", ...words("Чехол снимаем в октябре") }, [
    { rel: "answers", src: "@n", dst: made.question },
  ]);
  await page.goto(`./atom/${made.question}`);
  await oneEdge(title, line, read, page.locator(".facts dt"));
});

// The same text outside the page of a record. Each address is opened by itself: no other page has brought its styles
test("a foreign record and a Markdown file have the look of a record, and a long line stays inside", async ({
  page,
}) => {
  const text = `# Чехол ${RUN}\n\n${TEXT}\n\n- тент\n- колья\n\n\`\`\`\n${"тент;".repeat(80)}\n\`\`\`\n`;
  const file = { name: `chehol-${RUN}.md`, mimeType: "text/markdown", buffer: Buffer.from(text) };
  const read = page.locator(".prose");
  const looksRead = async () => {
    const ink = await read.evaluate((el) => getComputedStyle(el).color);
    for (const part of [read.locator("h2"), read.locator("p")]) {
      await expect(part).toHaveCSS("font-size", "17px");
      await expect(part).toHaveCSS("color", ink);
    }
    await expect(read.locator("h2")).toHaveCSS("font-weight", "600");
    await expect(read.locator("ul")).toHaveCSS("list-style-type", "disc");
    expect(await read.evaluate((el) => el.getBoundingClientRect().right <= innerWidth)).toBe(true);
    expect(await read.locator("pre").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  };

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./");
  await owner(page);
  const sent = await page.request.post("/api/v1/objects", {
    headers: { Origin: new URL(page.url()).origin },
    multipart: { file },
  });
  expect(sent.ok(), await sent.text()).toBe(true);
  const id = ((await sent.json()).id as string).replace(/^obj:/, "");
  await page.goto(`./object/${id}`);
  await page.getByRole("button", { name: file.name }).click();
  await looksRead();

  await page.goto("./new");
  await page.getByRole("button", { name: "Все поля" }).click();
  await page.getByRole("button", { name: "Добавить источник" }).click();
  await page.locator('input[type="file"]').setInputFiles(file);
  await looksRead();

  const crystal = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b";
  const wire = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5c";
  await page.route(`**/api/v1/crystals/${crystal}/far/records/${wire}`, (route) =>
    route.fulfill({
      json: {
        crystal: { id: crystal, name: "Палатки" },
        wire,
        page: { payload: { kind: "note", label: { ru: "Чехол" }, body: { ru: text } } },
        state: "fresh",
        kept: true,
        opened_at: null,
        own: null,
      },
    }),
  );
  await page.goto(`./far/${crystal}/${wire}`);
  await looksRead();
});
