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
  summary_plain: { ru: label },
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

/** The left edge of an element as the eye takes it: of a ground, its side; of a text, its first letter. */
const edge = (at: Locator) =>
  at.first().evaluate((el) => {
    const side = el.getBoundingClientRect().left;
    if (el.matches(".tw-band, .tw-state, .vpane")) return side;
    if (el instanceof HTMLTextAreaElement) return side + Number.parseFloat(getComputedStyle(el).paddingLeft);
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
  const title = page.locator("h1.title");
  const read = page.locator(".note > .prose");

  for (const [kind, ref] of Object.entries(made)) {
    await page.goto(`./atom/${ref}`);
    // a deviation has a second text of its own, «Решили»
    await expect(read.locator("p")).toHaveText(kind === "deviation" ? [TEXT, "Сняли в октябре."] : [TEXT]);
    await oneEdge(title, read, read.locator("p"));
    const said = await read.innerText();

    await page.getByRole("button", { name: /^Править, / }).click();
    const typed = page.locator(".cm--edit .cm-line", { hasText: TEXT });
    await expect(typed).toHaveText(TEXT);
    await oneEdge(page.locator(".title--edit"), typed);

    await page.goto(`./atom/${ref}?revision=1`);
    const whole = page.locator(".vwhole > .prose");
    await expect.poll(() => whole.innerText()).toBe(said);
    await oneEdge(page.locator(".vpane"), page.locator(".vwhole dt"), whole, whole.locator("p"));
  }

  await page.goto(`./atom/${made.question}`);
  await oneEdge(title, page.locator(".tw-state"));
  await page.goto(`./atom/${was}`);
  await oneEdge(title, page.locator(".note > .tw-band"), read);
});
