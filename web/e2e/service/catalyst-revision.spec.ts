import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

test("reopening and comparing revision reports projects both sides after a crystal is withdrawn", async ({
  page,
}) => {
  const { crystals, labels, reports } = JSON.parse(
    execFileSync(process.env.AMEMO_PYTHON ?? "python", [resolve("e2e/service/seed-revision.py")], {
      encoding: "utf8",
    }),
  ) as { crystals: [string, string]; labels: [string, string]; reports: [string, string] };
  const open = async () => {
    await page.goto("./");
    const nav = page.getByRole("navigation", { name: "Разделы" });
    const panel = page.getByRole("region", { name: "Каталист", exact: true });
    if (!(await panel.isVisible())) await nav.getByRole("button", { name: "Каталист", exact: true }).click();
    await panel.getByRole("button", { name: "Чаты", exact: true }).click();
    await panel.getByRole("button", { name: "Проверки", exact: true }).click();
    await panel.locator(`[data-report="${reports[1]}"]`).click();
    return panel;
  };
  let panel = await open();
  await expect(panel.getByRole("article")).toContainText(labels[1]);
  // a research of a finding: the service makes the offer, its start is held here
  await page.route("**/api/v1/catalyst/research/decisions", (route) => route.abort());
  await panel.getByRole("article").getByRole("button", { name: "Искать в сети" }).first().click();
  const search = panel.getByRole("article").getByRole("region", { name: "Искать в сети" });
  await search.getByRole("button", { name: "Дополнительно" }).click();
  await search.getByRole("spinbutton").fill("0.75");
  const offered = page.waitForResponse((r) => r.url().endsWith("/catalyst/research/offers"));
  const decided = page.waitForRequest((r) => r.url().endsWith("/catalyst/research/decisions"));
  await search.getByRole("button", { name: /^Найти, до 0,75\s\$$/ }).click();
  const offer = await offered;
  expect(offer.ok()).toBeTruthy();
  const body = offer.request().postDataJSON();
  expect(body.finding).toEqual({ report: reports[1], topic: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(body).not.toHaveProperty("context");
  expect((await decided).postDataJSON().decision).toBe("once");
  await page.reload();
  panel = await open();
  const report = panel.getByRole("article");
  // the app's select: a button named by its value and label, the entries in a list
  await report.getByRole("button", { name: "Подробнее" }).click();
  await panel.getByRole("button", { name: /Сравнить с проверкой$/ }).click();
  await page.locator(`[role="option"]:has([data-value="${reports[0]}"])`).click();
  await expect(report).toContainText(labels[1]);
  const policy = await (await page.request.get("/api/v1/catalyst/policy")).json();
  const change = await page.request.put("/api/v1/catalyst/policy", {
    headers: { Origin: new URL(page.url()).origin },
    data: { version: policy.version, crystal: crystals[1], mode: "deny", priority: "auto" },
  });
  expect(change.ok()).toBeTruthy();
  await expect(report).not.toContainText(labels[1], { timeout: 15000 });
  await expect(report).toContainText(labels[0]);
  await expect(report).not.toContainText("Разрешение подтверждено");
  await expect(report.getByRole("status")).toHaveText(/из 1$/);
});
