import { expect, type Page, test } from "@playwright/test";
import type { components } from "../../src/api/schema";

/** The author filter of the page (the side panel has a second one): a React Aria button with a list of options. */
async function pickAuthor(page: import("@playwright/test").Page, name: string) {
  await page
    .locator("main")
    .getByRole("button", { name: /Чьи записи/ })
    .click();
  await page.getByRole("option", { name, exact: true }).click();
}

// The author scope (All / Mine / Agents / Keeper) on the real service and sample filters by current writer. Hidden records and
// their links are neither drawn, picked nor reached from the keyboard; every record keeps its place in the layout, and
// the frame fits what is shown.
// Needs the e2e build (VITE_E2E_HANDLE=1) for window.__amemoMap: screen geometry of the real canvas.

type Node = components["schemas"]["GraphNode"];
type Handle = {
  screen: (id: string) => { x: number; y: number } | null;
  positions: (ids: string[]) => Record<string, { x: number; y: number }>;
  hidden: () => string[];
};

test.use({ reducedMotion: "reduce" });

async function graph(page: Page): Promise<Node[]> {
  const body = await (await page.request.get("/api/v1/graph", { params: { limit: "all" } })).json();
  return body.nodes;
}

const handle = (page: Page) =>
  page.waitForFunction(() => !!(window as unknown as { __amemoMap?: Handle }).__amemoMap);

async function screens(page: Page, ids: string[]) {
  return page.evaluate((list) => {
    const h = (window as unknown as { __amemoMap: Handle }).__amemoMap;
    return Object.fromEntries(list.map((id) => [id, h.screen(id)]));
  }, ids);
}

async function hidden(page: Page) {
  return page.evaluate(() => (window as unknown as { __amemoMap: Handle }).__amemoMap.hidden().sort());
}

/** Places in the layout itself, whatever the camera shows. */
async function places(page: Page, ids: string[]) {
  return page.evaluate(
    (list) => (window as unknown as { __amemoMap: Handle }).__amemoMap.positions(list),
    ids,
  );
}

function samePlaces(
  now: Record<string, { x: number; y: number }>,
  before: Record<string, { x: number; y: number }>,
  ids: string[],
) {
  for (const id of ids) {
    const [a, b] = [now[id], before[id]];
    if (!a || !b) throw new Error(`Missing place for ${id}`);
    expect(Math.abs(a.x - b.x)).toBeLessThan(0.5);
    expect(Math.abs(a.y - b.y)).toBeLessThan(0.5);
  }
}

async function settle(page: Page, ids: string[]) {
  // the reduced-motion layout is computed at once; wait until two reads agree
  let last = "";
  for (let i = 0; i < 20; i++) {
    const now = JSON.stringify(await screens(page, ids));
    if (now === last) return JSON.parse(now) as Record<string, { x: number; y: number }>;
    last = now;
    await page.waitForTimeout(250);
  }
  throw new Error("the map did not settle");
}

for (const scheme of ["light", "dark"] as const) {
  test(`${scheme}: Mine and Agents hide other authors on the same layout, pointer and keyboard skip them`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const nodes = await graph(page);
    expect(nodes.find((n) => n.label === "Ставим мачту на 2 м")?.author).toBe("owner");
    expect(nodes.find((n) => n.label === "Иней на корпусе завышает показания В-2")?.author).toBe("agent");
    const owner = nodes.filter((n) => n.author === "owner");
    const others = nodes.filter((n) => n.author !== "owner");
    const agent = nodes.filter((n) => n.author === "agent");
    const ownerIds = owner.map((n) => n.ref);
    const labels = new Set(owner.map((n) => n.label));

    await page.goto("./?view=map");
    const map = page.getByRole("application");
    await expect(map.locator("canvas").first()).toBeVisible();
    await handle(page);
    const ids = nodes.map((n) => n.ref);
    await settle(page, ids);
    const layout = await places(page, ids);
    const ownerLinks = await (await page.request.get("/api/v1/graph", { params: { limit: "all" } })).json();
    const own = new Set(ownerIds);
    const linksMine = (ownerLinks.edges as { src: string; dst: string }[]).filter(
      (e) => own.has(e.src) && own.has(e.dst),
    ).length;

    const author = page.locator("main").getByRole("button", { name: /Чьи записи/ });
    await pickAuthor(page, "Я");
    await expect(page).toHaveURL(/author=mine/);
    expect(await hidden(page)).toEqual(others.map((n) => n.ref).sort());
    await expect(map).toHaveAccessibleName(new RegExp(`${owner.length} .*${linksMine} `));
    // every record stays where it was in All; the frame fits the ones shown, so the points are read again
    const all = await settle(page, ids);
    samePlaces(await places(page, ids), layout, ids);

    // pointer: a hidden node is not pickable, a visible one is. Screen points are viewport coordinates.
    const box = await map.locator("canvas").first().boundingBox();
    if (!box) throw new Error("no canvas box");
    const free = await page.evaluate(
      ({ points }) =>
        points
          .filter(([, p]) => {
            const el = p && document.elementFromPoint(p.x, p.y);
            return el?.tagName === "CANVAS";
          })
          .map(([id]) => id),
      { points: Object.entries(all) },
    );
    const onCanvas = new Set(free);
    const inside = (p: { x: number; y: number }) =>
      p.x > box.x + 20 && p.y > box.y + 20 && p.x < box.x + box.width - 20 && p.y < box.y + box.height - 20;
    const nearest = (p: { x: number; y: number }, at: Record<string, { x: number; y: number } | null>) =>
      Math.min(...ownerIds.map((o) => Math.hypot((at[o]?.x ?? 1e9) - p.x, (at[o]?.y ?? 1e9) - p.y)));
    // the AI node farthest from every own node; the cards and records of the specs before this one crowd the
    // fitted view, so the camera zooms in on it (the wheel keeps the point under the pointer) until no own node
    // lies within 24 px of it
    const lonely = agent
      .filter((a) => {
        const p = all[a.ref];
        return !!p && onCanvas.has(a.ref) && inside(p);
      })
      .map((a) => ({ a, d: nearest(all[a.ref] as { x: number; y: number }, all) }))
      .sort((x, y) => y.d - x.d)[0]?.a;
    if (!lonely) throw new Error("no AI node on screen");
    let near = all;
    for (let i = 0; i < 8; i++) {
      const p = near[lonely.ref] as { x: number; y: number };
      if (nearest(p, near) > 24) break;
      await page.mouse.move(p.x, p.y);
      await page.mouse.wheel(0, -500);
      near = await settle(page, [lonely.ref, ...ownerIds]);
    }
    const at = near[lonely.ref] as { x: number; y: number };
    if (!(inside(at) && nearest(at, near) > 24)) throw new Error("no AI node far from own nodes on screen");
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, at)).toBe("CANVAS");
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(400);
    await expect(page.locator(".mapcard")).toHaveCount(0);
    const shown = new Set(
      await page.evaluate(
        ({ points }) =>
          points
            .filter(([, p]) => p && document.elementFromPoint(p.x, p.y)?.tagName === "CANVAS")
            .map(([id]) => id),
        { points: Object.entries(near) },
      ),
    );
    const target = owner.find((o) => {
      const p = near[o.ref];
      return !!p && inside(p) && shown.has(o.ref);
    });
    if (!target) throw new Error("no own node on screen");
    const tp = near[target.ref] as { x: number; y: number };
    await page.mouse.click(tp.x, tp.y);
    const card = page.locator(".mapcard");
    await expect(card.getByRole("heading")).toHaveText(target.label);

    // keyboard: arrows follow only visible links
    await map.focus();
    for (const key of ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].flatMap((k) => [k, k, k])) {
      await map.press(key);
      const heading = await card.getByRole("heading").textContent();
      expect(labels.has(heading ?? "")).toBe(true);
    }

    // Arrow navigation can pan the camera to a neighbour; another author scope fits its own records again.
    await map.press("Escape");
    await pickAuthor(page, "AI");
    await expect(page).toHaveURL(/author=agents/);
    expect(await hidden(page)).toEqual(
      nodes
        .filter((n) => n.author !== "agent")
        .map((n) => n.ref)
        .sort(),
    );
    await pickAuthor(page, "Все");
    expect(await hidden(page)).toEqual([]);
    const back = await settle(page, ids);
    samePlaces(await places(page, ids), layout, ids);
    for (const id of ids) {
      const p = back[id];
      if (!p) throw new Error(`Missing screen position for ${id}`);
      expect(p.x > box.x && p.y > box.y && p.x < box.x + box.width && p.y < box.y + box.height).toBe(true);
    }
  });
}

test("3D keeps the same world positions for visible nodes in Mine", async ({ page }) => {
  const nodes = await graph(page);
  const ownerIds = nodes.filter((n) => n.author === "owner").map((n) => n.ref);
  await page.goto("./?view=map");
  const map = page.getByRole("application");
  await map.getByRole("button", { name: "3D", exact: true }).click();
  await expect(map.locator("canvas[data-engine]")).toBeVisible();
  await handle(page);
  await page.waitForTimeout(1500);
  const read = () =>
    page.evaluate((ids) => (window as unknown as { __amemoMap: Handle }).__amemoMap.positions(ids), ownerIds);
  const all = await read();
  expect(Object.keys(all).length).toBeGreaterThan(0);
  await pickAuthor(page, "Я");
  expect((await hidden(page)).length).toBe(nodes.length - ownerIds.length);
  const mine = await read();
  for (const id of Object.keys(all)) {
    expect(Math.abs((mine[id]?.x ?? 0) - (all[id]?.x ?? 0))).toBeLessThan(0.5);
    expect(Math.abs((mine[id]?.y ?? 0) - (all[id]?.y ?? 0))).toBeLessThan(0.5);
  }
});

for (const width of [390, 412]) {
  test(`${width}px: the heading stays on one line, apart from the author switch, and the map keeps its height`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("./?author=mine");
    const name = page.locator(".home__intro h1");
    const author = page.locator("main").getByRole("button", { name: /Чьи записи/ });
    await expect(author).toBeVisible();
    const n = await name.boundingBox();
    const a = await author.boundingBox();
    if (!n || !a) throw new Error("no header boxes");
    const line = await name.evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight) || 40);
    expect(n.height).toBeLessThanOrEqual(line + 1); // one line
    const overlap = !(
      n.x + n.width <= a.x ||
      a.x + a.width <= n.x ||
      n.y + n.height <= a.y ||
      a.y + a.height <= n.y
    );
    expect(overlap).toBe(false);
    expect(a.x + a.width).toBeLessThanOrEqual(width);
    const canvas = await page.getByRole("application").locator("canvas").first().boundingBox();
    expect(canvas?.height ?? 0).toBeGreaterThan(200);
    await page.screenshot({ path: info.outputPath(`home-${width}.png`) });
  });
}
