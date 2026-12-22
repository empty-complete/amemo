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

// Roles of the graph against the real service and PostgreSQL: the sample's model link frost → v2_range has no
// review record (unreviewed, not counted), the nine notes written here by the person are manual (counted).
// X joins two triangles: the card shows its stage, verified neighbours, scope, rules and the real path on demand.

type Roles = components["schemas"]["GraphRoles"];
type Detail = components["schemas"]["GraphBridgeDetail"];

test.use({ reducedMotion: "reduce" });

const TAG = "роль-графа";
const LABEL = {
  A: "Роль: почему датчик врёт ночью",
  B: "Роль: конденсат на плате",
  C: "Роль: нагрев корпуса днём",
  D: "Роль: калибровка по эталону",
  E: "Роль: дрейф нуля",
  F: "Роль: поправка на температуру",
  X: "Роль: влажность и температура связаны",
  L: "Роль: фото платы",
} as const;
const PAIRS = ["AB", "BC", "CA", "DE", "EF", "FD", "CX", "XD", "LA"].map(
  (p) => [p.charAt(0), p.charAt(1)] as const,
);

async function nine(page: Page): Promise<Record<keyof typeof LABEL, string>> {
  // the person's session cookie is granted when the interface opens; writes then go as that person
  await page.goto("./?view=map");
  const found = await (await page.request.get("/api/v1/search", { params: { q: LABEL.X } })).json();
  const existing = found.items.find((r: { label: string }) => r.label === LABEL.X);
  if (!existing) {
    const proposals = Object.entries(LABEL).map(([key, label]) => ({
      target: "atom",
      payload: {
        ref: `@role_${key.toLowerCase()}`,
        kind: "note",
        label: { ru: label },
        summary_plain: { ru: label },
        body: { ru: label },
        basis: "author",
        tags: [TAG],
      },
    }));
    const links = PAIRS.map(([a, b]) => ({
      rel: "refines",
      src: `@role_${a.toLowerCase()}`,
      dst: `@role_${b.toLowerCase()}`,
    }));
    // from the page itself: the service grants the person's cookie only to its own interface
    const done = await page.evaluate(
      async (data) => {
        await fetch("/api/v1/session");
        const r = await fetch("/api/v1/submit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        return { status: r.status, text: await r.text() };
      },
      { proposals, links, reason: "e2e roles" },
    );
    expect(done.status, done.text).toBe(200);
  }
  const refs = {} as Record<keyof typeof LABEL, string>;
  for (const [key, label] of Object.entries(LABEL)) {
    const hit = await (await page.request.get("/api/v1/search", { params: { q: label } })).json();
    refs[key as keyof typeof LABEL] = hit.items.find((r: { label: string }) => r.label === label).ref;
  }
  return refs;
}

for (const scheme of ["light", "dark"] as const) {
  test(`roles in the ${scheme} theme: verified neighbours, bridge path on demand, author scope and statistics`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    const refs = await nine(page);
    const roles: Roles = await (await page.request.get("/api/v1/graph/roles")).json();
    const nodes = new Map(roles.nodes.map((n) => [n.ref, n]));

    // unreviewed evidence: the sample's model link is kept apart, never counted as verified
    expect(roles.totals.unreviewed_pairs).toBeGreaterThanOrEqual(1);
    const frost = roles.nodes.find((n) => n.label.startsWith("Иней на корпусе"));
    expect(frost?.unreviewed_neighbours).toBeGreaterThanOrEqual(1);
    // reviewed (manual) evidence: the person's links count
    expect(nodes.get(refs.X)).toMatchObject({ neighbours: 2, stage: "sprout" });
    expect(nodes.get(refs.A)).toMatchObject({ neighbours: 3, stage: "tree" });
    expect(roles.bridges.map((b) => b.ref)).toContain(refs.X);
    const detail: Detail = await (
      await page.request.get("/api/v1/graph/roles/bridge", {
        params: { ref: refs.X, snapshot: roles.snapshot },
      })
    ).json();
    expect(detail.groups.map((g) => g.path)).toEqual([
      [refs.X, refs.C],
      [refs.X, refs.D],
    ]);

    // the card: centre on X, select it from the keyboard
    await page.goto(`./?center=${encodeURIComponent(refs.X)}`);
    const map = page.getByRole("application");
    await expect(map.locator("canvas").first()).toBeVisible();
    await map.focus();
    await map.press("ArrowRight");
    const card = page.locator(".mapcard");
    await expect(card.getByRole("heading")).toHaveText(LABEL.X);
    const role = card.getByRole("group", { name: "Роль в графе" });
    await expect(role).toContainText("Росток");
    await expect(role).toContainText("Связана с 2 мыслями");
    await expect(role).toContainText("Соединяет 2 круга");
    await expect(role).toContainText("Все авторы · считаются только подтверждённые связи");
    await expect(card.getByText("Автор: вы")).toBeVisible();
    await role.getByRole("button", { name: "Показать круги и пути" }).click();
    const groups = role.getByRole("listitem");
    await expect(groups).toHaveCount(2);
    await expect(groups.nth(0)).toContainText(`Путь: ${LABEL.X} → ${LABEL.C}`);
    await expect(groups.nth(1)).toContainText(`Путь: ${LABEL.X} → ${LABEL.D}`);
    await expect(groups.nth(0)).toContainText("Круг: ");
    const colors = await role.evaluate((el) => {
      const s = getComputedStyle(el);
      const card = getComputedStyle(el.closest(".mapcard") as Element);
      return { text: s.color, bg: card.backgroundColor };
    });
    expect(colors.text).not.toBe(colors.bg);
    await info.attach(`card-${scheme}`, {
      body: await card.screenshot({ path: info.outputPath(`card-${scheme}.png`) }),
      contentType: "image/png",
    });

    // Home: the author dropdown dims the same full map; the sample's model facts are «Агентов»
    await page.goto("./?view=map");
    const app = page.getByRole("application");
    await expect(app.locator("canvas").first()).toBeVisible();
    const name = await app.getAttribute("aria-label");
    const author = page.locator("main").getByRole("button", { name: /Чьи записи/ });
    await expect(author).toHaveText(/Все/);
    await pickAuthor(page, "Мои");
    await expect(page).toHaveURL(/author=mine/);
    await expect(app).not.toHaveAttribute("aria-label", name ?? ""); // counts of the visible induced graph

    // statistics of the Mine scope equal the service's numbers
    const mine: Roles = await (
      await page.request.get("/api/v1/graph/roles", { params: { scope: "mine" } })
    ).json();
    expect(mine.nodes.some((n) => n.ref === frost?.ref)).toBe(false);
    await page.getByRole("button", { name: "Статистика графа" }).click();
    const stats = page.getByRole("region", { name: "Статистика графа" });
    const value = (term: string) =>
      stats.locator("div", { has: page.getByText(term, { exact: true }) }).locator("dd");
    await expect(value("Мыслей")).toHaveText(String(mine.totals.atoms));
    await expect(value("Подтверждённых связей")).toHaveText(String(mine.totals.pairs));
    await expect(value("Не на концах цепочек")).toHaveText(String(mine.totals.two_core_atoms));
    await expect(value("В плотных узлах")).toHaveText(String(mine.totals.tight_core_atoms));
    await expect(value("Мостов между кругами")).toHaveText(String(mine.bridges.length));
    await expect(stats).toContainText("Мои · считаются только подтверждённые связи");
    await info.attach(`home-${scheme}`, {
      body: await page.screenshot({ path: info.outputPath(`home-${scheme}.png`) }),
      contentType: "image/png",
    });
  });
}
