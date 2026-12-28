import { expect, test } from "@playwright/test";
import type { components } from "../../src/api/schema";

test.use({ reducedMotion: "reduce" });

for (const mode of ["2D", "3D"]) {
  const ru = mode === "2D";
  test(`${mode} follows a link from the hub, reads a recorded explanation and returns to the map`, async ({
    page,
  }, info) => {
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), ru ? "ru" : "en");
    if (!ru) await page.setViewportSize({ width: 390, height: 844 });
    const search = await page.request.get("/api/v1/search", { params: { q: "Датчик влажности В-2" } });
    const { items } = await search.json();
    const hub = items.find(
      (r: { ref: string; label: string }) => r.ref.startsWith("atm:") && r.label === "Датчик влажности В-2",
    );
    expect(hub).toBeDefined();
    const params = { ref: hub.ref, depth: 1 };
    const snapshot = await page.request.get("/api/v1/graph", { params });
    const graph: components["schemas"]["GraphResult"] = await snapshot.json();
    const edges = graph.edges.filter((edge) => edge.src === hub.ref || edge.dst === hub.ref);
    const frost = graph.nodes.find((n) => n.label.startsWith("Иней на корпусе"));
    if (!frost) throw new Error("Missing seeded frost observation");

    const requests: string[] = [];
    page.on("request", (req) => {
      const url = new URL(req.url());
      if (url.pathname.includes("/api/v1/")) requests.push(decodeURIComponent(url.pathname) + url.search);
    });
    await page.goto(`./?center=${encodeURIComponent(hub.ref)}`);
    const url = page.url();
    const map = page.getByRole("application");
    await expect(map.locator("canvas").first()).toBeVisible();
    if (!ru) {
      await map.getByRole("button", { name: "3D", exact: true }).click();
      await expect(map.locator("canvas[data-engine]")).toBeVisible();
    }
    const depth = map.getByRole("radio", { name: ru ? "Глубина 1" : "Depth 1" });
    await depth.click();
    await expect(map).toHaveAccessibleName(new RegExp(String(graph.nodes.length)));
    await map.press("ArrowRight");
    const card = page.locator(".mapcard");
    const toggle = card.getByRole("button", { name: ru ? /Связи · всего/ : /Links · .* total/ });
    await expect(card.getByRole("heading")).toHaveText(hub.label);
    await expect(card.locator("time")).toBeVisible();
    await expect(card.getByRole("listitem")).toHaveCount(0);
    // fold the card, its surroundings, its links: none of the seven links has a button of its own yet
    await expect(card.getByRole("button")).toHaveCount(3);
    expect(requests.some((path) => path.endsWith("/links") || path.includes("limit=all"))).toBe(false);
    const before = requests.length;
    await toggle.press("Space");
    const rows = card.getByRole("list");
    await expect(rows.getByRole("listitem")).toHaveCount(edges.length);
    await expect(
      card.getByText(ru ? `На этой карте: ${edges.length}` : `On this map: ${edges.length}`),
    ).toBeVisible();
    expect(await rows.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
    const target = rows.getByRole("button").filter({ hasText: frost.label });
    await expect(target).toContainText(
      ru ? "Поле записи · сюда · относится к" : "Record field · to here · about",
    );
    expect(
      requests.slice(before).filter((path) => path.includes("/graph") || path.includes("/records/")),
    ).toEqual([`/api/v1/records/${hub.ref}/links`]);
    await page.screenshot({ path: info.outputPath(`hub-${mode}.png`) });

    if (ru) await target.click();
    else await target.press("Enter");
    await expect(card.getByRole("heading")).toHaveText(frost.label);
    await expect(map).toBeFocused();
    await expect(page).toHaveURL(url);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(
      card.getByText(
        ru
          ? "Записанное пояснение: при инее шкала врёт у верхнего края"
          : "Recorded explanation: при инее шкала врёт у верхнего края",
      ),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath(`atom-${mode}.png`) });
    const open = card.getByRole("link", { name: ru ? "Открыть" : "Open", exact: true });
    await open.press("Enter");
    await expect(page).toHaveURL((loc) => decodeURIComponent(loc.pathname).endsWith(`/atom/${frost.ref}`));
    await page.goBack();
    await expect(page).toHaveURL(url);
    await expect(card.getByRole("heading")).toHaveText(frost.label);
    await expect(depth).toBeChecked();
    await expect(open).toBeFocused();
    if (!ru) await expect(map.locator("canvas[data-engine]")).toBeVisible();
  });
}

test("a kind-filtered record can have links in the vault and none on this map", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("amemo.locale", "en"));
  await page.goto("./?kind=parameter");
  const map = page.getByRole("application");
  await expect(map.locator("canvas").first()).toBeVisible();
  await map.press("ArrowRight");
  const card = page.locator(".mapcard");
  await card.getByRole("button", { name: /Links · [1-9]\d* total/ }).press("Enter");
  await expect(card.getByText("This record has no links on this map.")).toBeVisible();
  await expect(card.getByRole("listitem")).toHaveCount(0);
});
