import {
  type APIRequestContext,
  expect as baseExpect,
  type Page,
  request as pwRequest,
  test,
} from "@playwright/test";
import { pickAuthor } from "../select";
import { ofParts } from "./parts";

// A named group highlighted on the ordinary map (?center=…&molecule=…) against the real service. Needs the e2e
// handle (VITE_E2E_HANDLE build): window.__amemoMap.group() reports the highlighted members and links.
test.use({ reducedMotion: "reduce" });
test.describe.configure({ timeout: 180_000 });
const expect = baseExpect.configure({ timeout: 20_000 });

type Point = { x: number; y: number };
type Handle = {
  count: () => number;
  hidden: () => string[];
  positions: (ids: string[]) => Record<string, Point>;
  group: () => { members: string[]; links: string[] };
};
type W = { __amemoMap?: Handle };
const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

const ready = (page: Page) =>
  page.waitForFunction(() => ((window as unknown as W).__amemoMap?.count() ?? 0) > 0);
const group = (page: Page) =>
  page.evaluate(() => (window as unknown as W).__amemoMap?.group() ?? { members: [], links: [] });
const members = async (page: Page) => (await group(page)).members.sort();
const hidden = (page: Page) => page.evaluate(() => (window as unknown as W).__amemoMap?.hidden() ?? []);
const places = (page: Page, ids: string[]) =>
  page.evaluate((a) => (window as unknown as W).__amemoMap?.positions(a) ?? {}, ids);

async function seed(page: Page, tag: string) {
  await page.goto("./");
  await page.waitForLoadState("networkidle");
  const origin = new URL(page.url()).origin;
  await page.request.get("/api/v1/session", { headers: { "Sec-Fetch-Site": "same-origin" } });
  const atom = (ref: string, label: string, basis: string) => ({
    target: "atom",
    payload: {
      ref: `@${ref}`,
      kind: "note",
      basis,
      label: { ru: label },
      summary_plain: { ru: label },
      body: { ru: `${label}.` },
    },
  });
  const own = await page.request.post("/api/v1/submit", {
    headers: { Origin: origin },
    data: {
      proposals: [
        atom("question", `Вопрос о покрытии ${tag}`, "author"),
        atom("answer", `Ответ про покрытие ${tag}`, "author"),
        atom("other", `Посторонняя заметка ${tag}`, "author"),
        atom("part", `Площадь покрытия ${tag}`, "author"),
      ],
      links: [
        { rel: "answers", src: "@answer", dst: "@question" },
        { rel: "see_also", src: "@other", dst: "@question" },
        // a record with parts has the menu with its groups
        { rel: "part_of", src: "@part", dst: "@question" },
      ],
    },
  });
  expect(own.status(), await own.text()).toBe(200);
  const [question, answer, other] = (await own.json()).records.map((r: { ref: string }) => r.ref);
  // a record written by the model (no session cookie): the author scope «Mine» hides it
  const model: APIRequestContext = await pwRequest.newContext({ baseURL: origin });
  const ai = await model.post("/api/v1/submit", {
    headers: { Origin: origin },
    data: { proposals: [atom("ai", `Наблюдение модели ${tag}`, "assumed")], links: [] },
  });
  expect(ai.status(), await ai.text()).toBe(200);
  const aiRef = (await ai.json()).records[0].ref as string;
  await model.dispose();
  const link = await page.request.post("/api/v1/submit", {
    headers: { Origin: origin },
    // submit needs a proposal: an unlinked owner note rides along with the owner's link
    data: {
      proposals: [atom("tail", `Отдельная заметка ${tag}`, "author")],
      links: [{ rel: "refines", src: aiRef, dst: question }],
    },
  });
  expect(link.status(), await link.text()).toBe(200);
  const made = await page.request.post("/api/v1/molecules", {
    headers: { Origin: origin },
    data: {
      name: `Покрытие ${tag}`,
      rationale: "вопрос, ответ и наблюдение",
      members: [question, answer, aiRef],
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  return { question, answer, other, ai: aiRef, id: (await made.json()).id as string };
}

/** The page of a record → its group → the map. */
async function openOnMap(page: Page, map: string) {
  await ofParts(page, /^Покрытие /);
  await page
    .getByRole("dialog", { name: /^Покрытие / })
    .getByRole("link", { name: map })
    .click();
}

/** Places of ids once the renderer has them all, compared with the plain map's places. */
async function same(page: Page, b: Record<string, Point>, ids: string[]) {
  await expect.poll(async () => Object.keys(await places(page, ids)).length).toBe(ids.length);
  const a = await places(page, ids);
  for (const id of ids) {
    expect(a[id]?.x).toBeCloseTo(b[id]?.x ?? Number.NaN, 3);
    expect(a[id]?.y).toBeCloseTo(b[id]?.y ?? Number.NaN, 3);
  }
}

test("the group on the ordinary map: only visible members and real links, stable places, scope, 3D, Back", async ({
  page,
}, info) => {
  const s = await seed(page, `m${Date.now()}`);
  const ids = [s.question, s.answer, s.ai, s.other];

  // the plain map around the question: places to compare with
  await page.goto(`./?center=${encodeURIComponent(s.question)}`);
  await ready(page);
  await expect.poll(async () => Object.keys(await places(page, ids)).length).toBe(4);
  const plain = await places(page, ids);
  expect(await group(page)).toEqual({ members: [], links: [] });

  // ordinary path: the page of the record → its group → «Показать на карте»
  await page.goto(`./atom/${s.question}`);
  const card = page.url();
  await openOnMap(page, "Показать на карте");
  await expect(page).toHaveURL(/molecule=/);
  expect(new URL(page.url()).searchParams.get("center")).toBe(s.question);
  await ready(page);
  const map = page.getByRole("application");
  await expect(map.getByRole("status").filter({ hasText: "на карте 3 из 3" })).toBeVisible();
  await expect.poll(() => members(page)).toEqual([s.question, s.answer, s.ai].sort());
  // the see_also link to the outsider is real but not a group link; the outsider is not highlighted
  expect((await group(page)).links.sort()).toEqual([key(s.answer, s.question), key(s.ai, s.question)].sort());
  await same(page, plain, ids);
  await page.screenshot({ path: info.outputPath("group-2d.png") });

  // author scope «Mine»: the model's record and its link leave the highlight, the rest stay in place
  await pickAuthor(page, "Я");
  await expect(page).toHaveURL(/author=mine/);
  await expect(page).toHaveURL(/molecule=/);
  await expect.poll(() => members(page)).toEqual([s.question, s.answer].sort());
  expect((await group(page)).links).toEqual([key(s.answer, s.question)]);
  expect(await hidden(page)).toContain(s.ai);
  await expect(map.getByRole("status").filter({ hasText: "на карте 2 из 3" })).toBeVisible();
  await same(page, plain, [s.question, s.answer, s.other]);
  await page.screenshot({ path: info.outputPath("group-2d-mine.png") });

  // 3D: the same narrowed group on the same data
  await map.getByRole("button", { name: "3D", exact: true }).click();
  await expect(map.locator("canvas[data-engine]")).toBeVisible();
  await expect.poll(() => members(page)).toEqual([s.question, s.answer].sort());
  await page.screenshot({ path: info.outputPath("group-3d-mine.png") });
  await map.getByRole("button", { name: "3D", exact: true }).click();
  await expect(map.locator("canvas[data-engine]")).toHaveCount(0);

  // a selection survives Clear; Clear replaces the entry, so Back returns to the card
  await pickAuthor(page, "Все");
  await expect.poll(async () => (await members(page)).length).toBe(3);
  await map.focus();
  await map.press("ArrowRight");
  const starCard = page.locator(".mapcard");
  await expect(starCard.getByRole("heading")).toBeVisible();
  const picked = (await starCard.getByRole("heading").textContent()) ?? "";
  await map.getByRole("button", { name: "Снять подсветку" }).click();
  await expect(page).not.toHaveURL(/molecule=/);
  await expect(starCard.getByRole("heading")).toHaveText(picked);
  expect(await group(page)).toEqual({ members: [], links: [] });
  await same(page, plain, ids);
  await page.goBack();
  await expect(page).toHaveURL(card);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Вопрос о покрытии/);
});

test("narrow English: the badge fits, Back from the highlighted map returns to the card", async ({
  page,
}, info) => {
  await page.addInitScript(() => localStorage.setItem("amemo.locale", "en"));
  await page.setViewportSize({ width: 390, height: 844 });
  const s = await seed(page, `n${Date.now()}`);
  await page.goto(`./atom/${s.question}`);
  const card = page.url();
  await openOnMap(page, "Show on map");
  await ready(page);
  const badge = page.getByRole("application").getByRole("status").filter({ hasText: "3 of 3 on this map" });
  await expect(badge).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("group-narrow-en.png") });
  await page.goBack();
  await expect(page).toHaveURL(card);
});
