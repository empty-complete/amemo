import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { S } from "../src/features/news/kinds";
import { MOCK_APP, stillProfile } from "./russian-profile";

// Keep the mock's keys and actions, but send a different source name through the normal rendering path.
async function renameInNeeds(page: Page, before: string, after: string) {
  await page.addInitScript(
    ({ before, after }) => {
      const fetch = window.fetch;
      window.fetch = async (input, init) => {
        const response = await fetch(input, init);
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.pathname !== "/api/v1/needs" || !response.ok) return response;
        const data = JSON.parse(await response.text(), (_, value) => (value === before ? after : value));
        return Response.json(data);
      };
    },
    { before, after },
  );
}

type WithAnswers = typeof window & {
  sentAnswers: { key: string; answer: string }[];
  refuseAnswer: () => void;
  revised: boolean;
  reread: boolean;
};
type Revision =
  | "replaced"
  | "late"
  | "settings"
  | "background"
  | "unavailable"
  | "gone"
  | "long"
  | "triple"
  | "already";

// The GET can change independently of a pending answer.
async function reviseValues(page: Page, outcome: Revision) {
  if (outcome === "late" || outcome === "settings" || outcome === "background") await page.clock.install();
  await page.addInitScript((outcome) => {
    const fetch = window.fetch;
    const posts: WithAnswers["sentAnswers"] = [];
    const state = window as WithAnswers;
    state.sentAnswers = posts;
    let refused = false;
    let failed = false;
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const path = decodeURIComponent(url.pathname);
      if (path.startsWith("/api/v1/needs/two_values:")) {
        const request = input instanceof Request ? input : new Request(url, init);
        const { answer } = await request.clone().json();
        const key = path.slice("/api/v1/needs/".length);
        posts.push({ key, answer });
        if (key.endsWith(".22222222")) return Response.json({ undo: "new-answer" });
        if (outcome === "already") {
          const who = { name: "Ирина Волкова", uid: null, agent: null, client: null };
          return Response.json({ code: "already", answer: "right", who }, { status: 409 });
        }
        if (outcome === "late" || outcome === "settings")
          await new Promise<void>((resolve) => {
            state.refuseAnswer = resolve;
          });
        refused = true;
        return Response.json({ code: "changed" }, { status: 409 });
      }
      const afterRefusal = refused;
      const response = await fetch(input, init);
      if (path !== "/api/v1/needs" || !response.ok) return response;
      const data: S["Needs"] = await response.json();
      const row = data.items[0];
      if (!row || row.kind !== "two_values") throw new Error("Missing value question");
      if (posts.length && outcome === "unavailable" && !failed) {
        failed = true;
        return Response.json({ code: "db_unavailable" }, { status: 503 });
      }
      const answered = posts.at(-1)?.key.endsWith(".22222222");
      if (answered || (posts.length && (outcome === "gone" || outcome === "already")))
        return Response.json({ ...data, items: [], count: 0 });
      const revised = posts.length > 0 || state.revised;
      row.key += revised ? ".22222222" : ".11111111";
      if (revised) {
        const { sides } = row.values as NonNullable<S["NeedValues"]["two_values"]>;
        const [left, right] = sides;
        if (!left?.place || !right) throw new Error("Missing sides");
        left.value.amount = 18;
        left.place.page = 14;
        right.value.amount = 19;
        sides.reverse();
        row.refs.reverse();
        if (outcome === "long") {
          right.value.amount = null;
          right.value.value_text = "от 15 до 19 при порывах";
          right.value.unit = null;
        }
        if (outcome === "triple") {
          const third = { ref: "atm:0194a3c0-0000-7000-8000-000000000204", title: "При порывах" };
          sides.push({ ...right, ...third, value: { ...right.value, amount: 21 } });
          row.refs.push(third);
        }
        if (afterRefusal) state.reread = true;
      }
      return Response.json(data);
    };
  }, outcome);
  return () => page.evaluate(() => (window as WithAnswers).sentAnswers);
}

async function expectReadable(label: Locator) {
  // IntersectionObserver sees clipping by ancestors. The text must also fit inside its own box.
  await expect(label).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(() =>
      label.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const text = range.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return (
          text.width > 0 &&
          text.height > 0 &&
          text.left >= box.left - 1 &&
          text.right <= box.right + 1 &&
          text.top >= box.top - 1 &&
          text.bottom <= box.bottom + 1
        );
      }),
    )
    .toBe(true);
}

async function expectRefusal(page: Page, key: string | null, button: Locator, answer: string) {
  const sent = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname.startsWith("/api/v1/needs/"),
  );
  await button.click();
  const response = await sent;
  expect(decodeURIComponent(new URL(response.url()).pathname)).toBe(`/api/v1/needs/${key}`);
  expect(response.request().postDataJSON()).toEqual({ answer });
  expect(response.status()).toBe(409);
  expect(await response.json()).toMatchObject({ code: "changed" });
}

// Measure the lines of text, not the extra room that a link gives a finger.
async function expectValueSpacing(row: Locator, links = 1) {
  await expect
    .poll(() =>
      row.evaluate((el) => {
        const above = el.querySelector(".need-text > .need-error") ?? el.querySelector("h2");
        const actions = el.querySelector(":scope > .need-actions");
        const labels = [...el.querySelectorAll(".need-fact > [data-name]")];
        const [first, second] = labels.map((label) => label.getBoundingClientRect());
        if (!above || !actions || !first || !second) return [];
        return [
          first.top - above.getBoundingClientRect().bottom,
          second.top - first.bottom,
          actions.getBoundingClientRect().top - second.bottom,
          ...labels.flatMap((label) => {
            const name = label.parentElement?.querySelector(".news-short");
            return name ? [name.getBoundingClientRect().top - label.getBoundingClientRect().top] : [];
          }),
        ].map(Math.round);
      }),
    )
    .toEqual([12, 12, 12, ...Array(links).fill(0)]);
}

async function citationTarget(cite: Locator, minimum: number) {
  await expect(cite).toBeInViewport({ ratio: 0.99 });
  const link = await cite.boundingBox();
  if (!link) throw new Error("Missing citation");
  expect(link.height).toBeGreaterThanOrEqual(minimum);
  const hits = await cite.evaluate((button) => {
    const { x, top, bottom, width } = button.getBoundingClientRect();
    const center = x + width / 2;
    return [top + 3, bottom - 3].map((y) => button.contains(document.elementFromPoint(center, y)));
  });
  expect(hits).toEqual([true, true]);
  return link;
}

async function expectCitationHint(page: Page, row: Locator, name: string) {
  const hint = page.locator(".frametip[data-whole]");
  await expect(hint).toHaveText(name);
  await expect(hint).toBeVisible();
  await expect(hint).toHaveCSS("opacity", "1");
  await expectReadable(hint);
  // The hint ignores pointer events, so hit testing alone cannot tell what it covers.
  await expect
    .poll(() =>
      row.evaluate((el) => {
        const tip = document.querySelector(".frametip[data-whole]")?.getBoundingClientRect();
        if (!tip?.width || !tip.height) return ["missing hint"];
        const parts = "h2, .need-error, .need-fact > [data-name], .news-cite, :scope > .need-actions";
        return [el, ...el.querySelectorAll(parts)]
          .filter((part) => {
            const box = part.getBoundingClientRect();
            return (
              tip.top < box.bottom && tip.bottom > box.top && tip.left < box.right && tip.right > box.left
            );
          })
          .map((part) => part.className || part.tagName);
      }),
    )
    .toEqual([]);
}

test("a focused citation follows its shifted row until the link disappears", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await page.goto("./news?needs=two_values");
  const row = page.locator('[data-question^="two_values:"]');
  const cite = row.locator(".news-cite");
  const name = "Паспорт канатной дороги";
  await row.locator("a.need-title").press("Tab");
  await expect(cite).toBeFocused();
  await expectCitationHint(page, row, name);
  const movement = await row.evaluate((el) => {
    const before = el.getBoundingClientRect();
    const notice = document.createElement("div");
    notice.style.height = "72px";
    el.closest(".needs")?.before(notice);
    const after = el.getBoundingClientRect();
    return [after.top - before.top, after.height - before.height, after.width - before.width];
  });
  expect(movement).toEqual([72, 0, 0]);
  await expectCitationHint(page, row, name);
  await expect
    .poll(() =>
      row.evaluate((el) => {
        const tip = document.querySelector(".frametip[data-cited]")?.getBoundingClientRect();
        return tip && Math.round(tip.top - el.getBoundingClientRect().bottom);
      }),
    )
    .toBe(8);
  await expect(cite).toBeFocused();
  await cite.evaluate((el) => el.remove());
  await expect(page.locator(".frametip[data-cited]")).toHaveCount(0);
});

test("an old bookmark leads to the matching question", async ({ page }) => {
  await page.goto("./review/0194a3c0-0000-7000-8000-000000015000?needs=edit");
  await expect(page).toHaveURL(/\/news\?item=/);
  await expect(page.locator(".need")).toBeFocused();
  await expect(page.locator(".needs [title]")).toHaveCount(0);
});

test("an old bookmark opens the group that holds its question", async ({ page }) => {
  await page.goto("./review/0194a3c0-0000-7000-8000-000000018001?needs=import");
  await expect(page.locator(".need-child").nth(1)).toBeFocused();
  await expect(page.locator("button.need-title")).toHaveAttribute("aria-expanded", "true");
});

test("a cut name has an in-app hint with the whole title", async ({ page, isMobile }) => {
  test.skip(isMobile, "pointer on the desktop");
  await page.goto("./news?needs=long");
  const title = page.locator(".need-title");
  await title.hover();
  await expect(page.locator(".frametip[data-whole]")).toHaveText(
    "Расстояние от первой опоры до верхней станции по проекту канатной дороги",
  );
  await expect(page.locator(".needs [title]")).toHaveCount(0);
});

test("the edit title fits at 1024 and its arrow survives a longer name", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto("./news?needs=edit");
  const title = page.locator("a.need-title");
  await expect(title).toHaveAccessibleName("Codex предлагает правку: «Канатная дорога на Чайную гору»");
  const name = title.locator("[data-name]");
  expect(await name.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  for (const width of [1024, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await name.evaluate((el) => {
      el.textContent = "A long record name ".repeat(20);
    });
    expect(await name.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    const box = await title.boundingBox();
    const sign = await title.locator("svg").boundingBox();
    if (!box || !sign) throw new Error("Missing title or arrow");
    expect(sign.x + sign.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(sign.y + sign.height).toBeLessThanOrEqual(box.y + box.height + 1);
    expect(sign.y).toBeGreaterThanOrEqual(box.y + box.height - 20);
  }
});

test("at 1024 a group keeps its heading and answers in place while opening", async ({ page, isMobile }) => {
  test.skip(isMobile, "pointer on the desktop");
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto("./news?needs=doubles");
  const group = page.locator(".need[data-group]");
  const title = group.locator("button.need-title");
  const actions = group.locator(":scope > .need-actions");
  await expect(title).toBeVisible();
  await expect(page.locator(".sheet-head #news-head")).toBeVisible();
  const before = [await title.boundingBox(), await actions.boundingBox()];
  const [question, pair] = before;
  if (!question || !pair) throw new Error("Missing question or answers");
  expect(pair.x).toBeGreaterThanOrEqual(question.x + question.width);
  await title.hover();
  expect([await title.boundingBox(), await actions.boundingBox()]).toEqual(before);
  await title.click();
  const child = group.locator(".need-child").first();
  await expect(child).toBeVisible();
  await expect(child).toHaveCSS("padding-top", "8px");
  await expect(child).toHaveCSS("padding-bottom", "8px");
  await child.locator(".news-word").last().hover();
  expect([await title.boundingBox(), await actions.boundingBox()]).toEqual(before);
  await expect(group.locator(".need-items")).toHaveCSS("margin-top", "12px");
  await expect(group.locator(".need-items")).toHaveCSS("border-top-width", "1px");
});

test("on a phone the gaps above and below the answers match", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./news?needs=signin");
  const row = page.locator(".need");
  await expect(row).toBeVisible();
  await expect(row.locator(".need-title")).toHaveCSS("text-wrap", "balance");
  const text = await row.locator(".need-text").boundingBox();
  const pair = await row.locator(".need-actions").boundingBox();
  const box = await row.boundingBox();
  if (!text || !pair || !box) throw new Error("Missing question or answers");
  expect(pair.y - text.y - text.height).toBeCloseTo(box.y + box.height - pair.y - pair.height, 0);
});

test("refusing access in the dialog sends the decision and answers the row", async ({ page }) => {
  await page.goto("./news?needs=signin");
  await page.getByRole("button", { name: /^Выбрать доступ,/ }).click();
  const dialog = page.getByRole("dialog", { name: "Доступ для Claude" });
  const sent = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().includes("/api/v1/cloud-access/requests/"),
  );
  await dialog.getByRole("button", { name: "Отказать" }).click();
  expect((await sent).postDataJSON()).toEqual({ decision: "deny" });
  await expect(dialog).toBeHidden();
  await expect(page.locator(".need > .need-actions")).toHaveText("Отказано");
});

test("a refusal pressed in the access window reaches the row under it", async ({ page }) => {
  await page.goto("./news?needs=signin");
  await page.getByRole("button", { name: /^Выбрать доступ,/ }).click();
  const dialog = page.getByRole("dialog", { name: "Доступ для Claude" });
  await dialog.getByRole("button", { name: "Отказать" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".need").getByText("Отказано")).toBeVisible();
});

test("one answer stays on Back and leaves on a new visit", async ({ page }) => {
  await page.goto("./news?needs=edit");
  const row = page.locator(".need");
  await row.locator(".news-btn").last().click();
  await expect(row.getByRole("button", { name: "Отменить" })).toBeFocused();
  await page.locator(".news-lines a").click();
  await page.goBack();
  await expect(row).toHaveAttribute("data-done", "true");
  await page.goto("./news");
  await expect(page.locator(".news-empty")).toBeVisible();
});

test("a failed answer keeps the facts and height of a row and its open group", async ({ page }) => {
  await page.goto("./news?needs=import&refuse=yes");
  const group = page.locator(".need[data-group]");
  await group.locator(".need-title").first().click();
  const child = page.locator(".need-child").first();
  await expect(child).toBeVisible();
  for (const width of [390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    if (width !== 390) {
      await page.reload();
      await group.locator(".need-title").first().click();
      await expect(child).toBeVisible();
    }
    for (const row of [group, child]) {
      const facts = row.locator(":scope > .need-text .need-facts");
      const height = await facts.evaluate((el) => (el as HTMLElement).offsetHeight);
      await row.locator(":scope > .need-actions button").last().click();
      await expect(facts.getByRole("alert")).toBeVisible();
      expect(await facts.evaluate((el) => (el as HTMLElement).offsetHeight)).toBe(height);
      await expect(child).toBeVisible();
    }
    const common = group.locator(":scope > .need-text [role=alert]");
    await expect(common).toBeHidden();
    await expect(child.getByRole("alert")).toBeVisible();
    await group.locator("button.need-title").click();
    await expect(common).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

for (const comparison of [false, true]) {
  for (const outcome of ["replaced", "late", "settings", "background", "unavailable", "gone"] as const) {
    test(`changed question in the ${comparison ? "comparison" : "list"} is ${outcome}`, async ({ page }) => {
      const posts = await reviseValues(page, outcome);
      await page.setViewportSize({ width: comparison ? 390 : 360, height: 844 });
      await page.goto("./news?needs=two_values");
      const row = page.locator('[data-question^="two_values:"]');
      const key = await row.getAttribute("data-question");
      if (!key?.endsWith(".11111111")) throw new Error("Missing first revision");
      const next = key.replace(".11111111", ".22222222");
      if (comparison) await row.locator("a.need-title").press("Enter");
      const sheet = comparison ? page.locator(".news-values") : row;
      const panel = page.locator(".news-document");
      const pager = panel.locator(".news-pager");
      const footer = panel.locator("footer");
      const buttons = footer.locator("button");
      const press = (key: string) => page.keyboard.press(key);
      await sheet.locator(".news-cite").press("Enter");
      await expect(panel.locator("header button")).toBeFocused();
      await expect(pager).toBeVisible();
      await press("Tab");
      await press("Tab");
      await expect(pager.locator("button").last()).toBeFocused();
      await press("Enter");
      await expect(pager).toHaveText("Стр. 13 из 36");
      await press("Tab");
      await expect(buttons.first()).toBeFocused();
      if (outcome !== "background") await press("Enter");
      const ref = "atm:0194a3c0-0000-7000-8000-000000000202";
      const first = { key, answer: comparison ? ref : "left" };
      const sent = outcome === "background" ? [] : [first];
      if (outcome === "gone") {
        const message = page.getByText("Ответ не сохранён. Вопроса больше нет.");
        await expect(message).toBeFocused();
        await expect(panel).toHaveCount(0);
        await expect(sheet).toHaveCount(0);
        await expect(page.locator(".news-page [inert]")).toHaveCount(0);
        await press("Enter");
        expect(await posts()).toEqual([first]);
        return;
      }
      const alert = footer.getByRole("alert", { includeHidden: true });
      const warning = "Вопрос изменился. Сверьте значения заново.";
      const question = "Скорость ветра: 19 м/с или 18 м/с?";
      const choices = comparison ? ["18 м/с"] : ["19 м/с", "18 м/с"];
      const settings = outcome === "settings" || outcome === "background";
      if (outcome === "late" || settings) {
        await expect.poll(posts).toEqual(sent);
        const win = page.locator(".setwin");
        if (settings) {
          await press("Control+Comma");
          await expect(win.locator(":focus")).toBeVisible();
        }
        // Returning to a stale tab triggers an independent GET before the 15 s answer timeout.
        await page.clock.fastForward(5_100);
        await page.evaluate(() => {
          (window as WithAnswers).revised = true;
          window.dispatchEvent(new Event("visibilitychange"));
        });
        await expect(alert).toHaveText(warning);
        if (settings) await expect(win.locator(":focus")).toBeVisible();
        else await expect(alert).toBeFocused();
        await expect(footer.locator("strong")).toHaveText(question);
        await expect(buttons).toHaveText(choices);
        if (outcome !== "background") {
          await page.evaluate(() => (window as WithAnswers).refuseAnswer());
          await expect.poll(() => page.evaluate(() => (window as WithAnswers).reread)).toBe(true);
        }
        if (settings) {
          await expect(win.locator(":focus")).toBeVisible();
          await win.locator(".setview__close").click();
        }
      }
      if (outcome === "unavailable") {
        await expect(alert).toHaveText("Не удалось обновить вопрос");
        await expect(buttons).toHaveText(["Повторить"]);
        await expect(buttons).toBeFocused();
        await expect(pager).toHaveText("Стр. 13 из 36");
        await press("Enter");
      }
      await expect(alert).toHaveText(warning);
      await page.waitForTimeout(450); // the old press is no longer held by guard.ts
      await expect(alert).toBeFocused();
      await expectReadable(alert);
      await expect(footer.locator("strong")).toHaveText(question);
      await expect(buttons).toHaveText(choices);
      await expect(panel).toHaveAccessibleName("Паспорт канатной дороги");
      await expect(pager).toHaveText("Стр. 13 из 36");
      if (comparison) await expect(sheet.locator(".news-value > strong")).toHaveText([/^19\s/, /^18\s/]);
      else {
        await expect(row).toHaveAttribute("data-question", next);
        await expect(row.locator(".need-fact > [data-name]")).toHaveText([/^19\s/, /^18\s/]);
      }
      await press("Enter");
      expect(await posts()).toEqual(sent);
      await press("Tab");
      if (!comparison) await press("Tab");
      await expect(buttons.last()).toBeFocused();
      await press("Enter");
      await expect(panel).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Отменить" })).toBeFocused();
      await expect(page.locator(".news-page .need-error")).toHaveCount(0);
      expect(await posts()).toEqual([...sent, { key: next, answer: comparison ? ref : "right" }]);
    });
  }
}

for (const outcome of ["long", "triple", "already"] as const) {
  test(`focus returns to the sheet after a document answer is ${outcome}`, async ({ page }) => {
    const posts = await reviseValues(page, outcome);
    const comparison = outcome === "already";
    await page.setViewportSize({ width: comparison ? 390 : 360, height: 844 });
    await page.goto("./news?needs=two_values");
    const row = page.locator('[data-question^="two_values:"]');
    const key = await row.getAttribute("data-question");
    if (comparison) await row.locator("a.need-title").press("Enter");
    const sheet = comparison ? page.locator(".news-values") : row;
    const cite = sheet.locator(".news-cite");
    const panel = page.locator(".news-document");
    const press = (key: string) => page.keyboard.press(key);
    await cite.press("Enter");
    await expect(panel.locator("header button")).toBeFocused();
    await expect(panel.locator(".news-pager")).toBeVisible();
    for (let i = 0; i < 3; i++) await press("Tab");
    await expect(panel.locator("footer button").first()).toBeFocused();
    await press("Enter");
    if (comparison) {
      await expect(sheet.locator(".need-actions.shows")).toHaveText("Выбрано · Ирина Волкова");
      await expect(page.getByRole("button", { name: "Отменить" })).toHaveCount(0);
    } else {
      await expect(panel.getByRole("alert")).toBeFocused();
      await expect(panel.locator("footer button")).toHaveText("Сравнить");
      await expect(cite).toHaveCount(0);
      await expect(row.locator(".need-fact")).toHaveCount(outcome === "triple" ? 3 : 2);
      await press("Escape");
    }
    await expect(panel).toHaveCount(0);
    await expect(page.locator(".news-page [inert]")).toHaveCount(0);
    const target = comparison ? page.locator(".news-pair h1") : row.getByRole("alert");
    await expect(target).toBeFocused();
    await press("Enter");
    await press("Tab");
    const next = comparison ? cite : row.getByRole("button", { name: /^Сравнить,/ });
    await expect(next).toBeFocused();
    const answer = comparison ? "atm:0194a3c0-0000-7000-8000-000000000202" : "left";
    expect(await posts()).toEqual([{ key, answer }]);
  });
}

for (const entry of ["refuted", "two_values", "comparison"]) {
  test(`only visible answers take keyboard input with a document open in ${entry}`, async ({ page }) => {
    const comparison = entry === "comparison";
    const kind = comparison ? "two_values" : entry;
    const sent: { path: string; answer: string }[] = [];
    page.on("request", (request) => {
      const path = decodeURIComponent(new URL(request.url()).pathname);
      if (request.method() === "POST" && path.startsWith("/api/v1/needs/"))
        sent.push({ path, answer: request.postDataJSON().answer });
    });
    await page.setViewportSize({ width: 360, height: 844 });
    await page.goto(`./news?needs=${kind}&refuse=yes`);
    const row = page.locator(`[data-question^="${kind}:"]`);
    const key = await row.getAttribute("data-question");
    if (comparison) await row.locator("a.need-title").press("Enter");
    const sheet = comparison ? page.locator(".news-values") : row;
    const cite = sheet.locator(".news-cite");
    const under = sheet.locator(comparison ? ".need-actions button" : ":scope > .need-actions button");
    const panel = page.locator(".news-document");
    const close = panel.locator("header button");
    const choices = panel.locator("footer button");
    const press = (key: string) => page.keyboard.press(key);
    await cite.press("Enter");
    await expect(close).toBeFocused();
    await expect(panel.locator("[aria-keyshortcuts]")).toHaveCount(0);
    await expect(under).toHaveCount(2);
    await expect
      .poll(() => under.evaluateAll((els) => els.every((el) => !!el.closest("[inert]"))))
      .toBe(true);
    await press("Shift+Tab");
    await expect(page.locator(".news-page :focus")).toHaveCount(0);
    await expect(page.locator(".bar :focus")).toHaveCount(1);
    await press("Tab");
    await expect(close).toBeFocused();
    await press("Enter");
    await expect(cite).toBeFocused();
    await expect(page.locator(".news-page [inert]")).toHaveCount(0);
    await press("Enter");
    await expect(close).toBeFocused();
    await expect(panel.locator(".news-pager")).toBeVisible();
    await press("Tab");
    await press("Tab");
    await expect(panel.locator(".news-pager button").last()).toBeFocused();
    await press("Tab");
    await expect(choices.first()).toBeFocused();
    if (!comparison) await press("Tab");
    await expect(choices.last()).toBeFocused();
    await press("Tab");
    await expect(page.locator(".news-page :focus")).toHaveCount(0);
    await press("Shift+Tab");
    await expect(choices.last()).toBeFocused();
    if (!comparison) await press("Shift+Tab");
    await expect(choices.first()).toBeFocused();
    expect(sent).toEqual([]);
    await press("Enter");
    await expect(panel.getByRole("alert")).toHaveText("Не получилось");
    await expect(choices.first()).toBeFocused();
    const answer = comparison ? "atm:0194a3c0-0000-7000-8000-000000000202" : "left";
    expect(sent).toEqual([{ path: `/api/v1/needs/${key}`, answer }]);
    await page.setViewportSize({ width: 704, height: 844 });
    await expect(close).toBeFocused();
    await press("Shift+Tab");
    await expect(under.last()).toBeFocused();
    await page.setViewportSize({ width: 703, height: 844 });
    await expect(close).toBeFocused();
    await press("Escape");
    await expect(cite).toBeFocused();
    await press("Tab");
    await expect(under.first()).toBeFocused();
    if (comparison) {
      await press("Shift+Tab");
      await press("Enter");
      await expect(close).toBeFocused();
      await page.goBack();
      await expect(row).toBeFocused();
      await expect(page.locator(".news-page [inert]")).toHaveCount(0);
      await press("Tab");
      await expect(row.locator("a.need-title")).toBeFocused();
    }
    expect(sent).toHaveLength(1);
  });
}

for (const lang of ["ru", "en"] as const) {
  test.describe(`a refused value in ${lang}`, () => {
    if (lang === "en") test.use({ locale: "en-US", storageState: stillProfile(MOCK_APP) });
    const failed = lang === "ru" ? "Не получилось" : "It did not work";
    const unit = lang === "ru" ? "м/с" : "m/s";
    const number = lang === "ru" ? "стр. 12" : "p. 12";

    for (const width of [360, 390]) {
      test(`both values and the citation survive two refusals at ${width}`, async ({ page, isMobile }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto("./news?needs=two_values&refuse=yes");
        const row = page.locator('[data-question^="two_values:"]');
        const key = await row.getAttribute("data-question");
        const choices = row.locator(":scope > .need-actions button");
        const facts = row.locator(".need-fact > [data-name]");
        const cite = row.locator(".news-cite");
        const alert = row.getByRole("alert");
        const joined = unit.replace("/", "/\u2060");
        const press = (x: number, y: number) =>
          isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
        for (const answer of ["left", "right"]) {
          if (answer === "right") await page.waitForTimeout(450); // guard.ts holds a press for 400 ms
          await expectRefusal(page, key, choices.nth(answer === "left" ? 0 : 1), answer);
          await expect(alert).toHaveText(failed);
          await expect(row).not.toHaveAttribute("data-done", "true");
          await expect(choices).toHaveText([`12 ${unit}`, `15 ${unit}`]);
          await expect(facts).toHaveText([`12 ${joined} –`, `15 ${joined} – Когда останавливать кабины`]);
          await expect(cite).toHaveAccessibleName(`Паспорт…, ${number}`);
          await expect(cite).toHaveAccessibleDescription("Паспорт канатной дороги");
          await row.locator("a.need-title").press("Tab");
          await expect(cite).toBeFocused();
          await expect(cite).toBeInViewport({ ratio: 0.99 });
          await expect(cite).toHaveCSS("outline-style", "solid");
          await expect(cite).toHaveCSS("outline-offset", "-2px");
          await expectCitationHint(page, row, "Паспорт канатной дороги");
          const short = cite.locator(".news-fit:not([data-cut]) > :first-child");
          const pageNumber = cite.locator(".news-page-number");
          await expect(short).toHaveText("Паспорт…,");
          await expect(pageNumber).toHaveText(number);
          for (const line of [alert, facts.first(), facts.last(), short, pageNumber]) {
            await expectReadable(line);
          }
          await expectValueSpacing(row);
          const link = await citationTarget(cite, 44);
          const plain = await facts.last().boundingBox();
          if (!plain) throw new Error("Missing second value");
          expect(plain.y).toBeGreaterThanOrEqual(link.y + link.height - 1);
          const panel = page.locator(".news-document");
          await press(plain.x + plain.width / 2, plain.y + plain.height / 2);
          await expect(panel).toBeHidden();
          const y = answer === "left" ? link.y + 3 : link.y + link.height - 3;
          await press(link.x + link.width / 2, y);
          await expect(panel).toHaveAccessibleName("Паспорт канатной дороги");
          await page.keyboard.press("Escape");
          await expect(panel).toBeHidden();
          await expect(cite).toBeFocused();
          await expectCitationHint(page, row, "Паспорт канатной дороги");
        }
      });

      test(`the citation hint clears the question at both window edges at ${width}`, async ({ page }) => {
        const name = "Паспорт канатной дороги от нижней станции до вершины Чайной горы";
        await renameInNeeds(page, "Паспорт канатной дороги", name);
        await page.setViewportSize({ width, height: 520 });
        await page.goto("./news?needs=crowded&refuse=yes");
        const row = page.locator('[data-question^="refuted:"]').first();
        const key = await row.getAttribute("data-question");
        const cite = row.locator(".news-cite");
        await expectRefusal(page, key, row.locator(":scope > .need-actions button").first(), "left");
        await expect(row.getByRole("alert")).toHaveText(failed);
        for (const edge of ["start", "end"] as const) {
          await row.evaluate(async (el, block) => {
            el.scrollIntoView({ block });
            await new Promise<number>(requestAnimationFrame);
          }, edge);
          const box = await row.boundingBox();
          if (!box) throw new Error("Missing question");
          if (edge === "start") expect(box.y).toBeLessThan(80);
          else expect(box.y + box.height).toBeGreaterThan(480);
          await row.locator("a.need-title").press("Tab");
          await expect(cite).toBeFocused();
          await expectCitationHint(page, row, name);
          await page.keyboard.press("Enter");
          await expect(page.locator(".news-document")).toHaveAccessibleName(name);
          await page.keyboard.press("Escape");
          await expect(cite).toBeFocused();
          await expectCitationHint(page, row, name);
        }
      });
    }

    test("a refused question reflows in both directions after a retry", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("./news?needs=two_values&refuse=yes");
      const row = page.locator('[data-question^="two_values:"]');
      const key = await row.getAttribute("data-question");
      const choices = row.locator(":scope > .need-actions button");
      const alert = row.getByRole("alert");
      const facts = row.locator(".need-fact > [data-name]");
      const joined = unit.replace("/", "/\u2060");
      const cite = row.locator(".news-cite");
      const short = cite.locator(".news-fit:not([data-cut]) > :first-child");
      const pageNumber = cite.locator(".news-page-number");
      await expectRefusal(page, key, choices.first(), "left");
      await expect(alert).toHaveText(failed);
      await page.evaluate(async () => void (await document.fonts.ready));
      const height = () => row.evaluate((el) => el.getBoundingClientRect().height);
      const wide = await height();
      for (const width of [1024, 360, 390, 1024, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        if (width === 360) {
          await expectValueSpacing(row);
          await expectReadable(short);
          await page.waitForTimeout(450); // guard.ts holds a press for 400 ms
          await expectRefusal(page, key, choices.last(), "right");
        }
        await expect(alert).toHaveText(failed);
        await expectReadable(alert);
        await expect(row).not.toHaveAttribute("data-done", "true");
        await expect(choices).toHaveText([`12 ${unit}`, `15 ${unit}`]);
        await expect(facts).toHaveCount(2);
        await expect(facts).toHaveText([`12 ${joined} –`, `15 ${joined} – Когда останавливать кабины`]);
        await expectReadable(facts.first());
        await expectReadable(facts.last());
        await expect(cite).toBeInViewport({ ratio: 0.99 });
        await expect(cite).toHaveAccessibleName(
          width < 1440 ? `Паспорт…, ${number}` : `Паспорт канатной дороги ${number}`,
        );
        await expect(cite).toHaveAccessibleDescription(width < 1440 ? "Паспорт канатной дороги" : "");
        await expect(pageNumber).toHaveText(number);
        await expectReadable(pageNumber);
        if (width < 1440) {
          await expect(short).toHaveText("Паспорт…,");
          await expectReadable(short);
        } else {
          await expect(cite.locator(".news-short")).toBeHidden();
          await expectReadable(cite.locator(":scope > [data-name]"));
          await expect.poll(height).toBeCloseTo(wide, 0);
        }
        if (width <= 390) {
          await expectValueSpacing(row);
          await citationTarget(cite, 44);
        }
      }
    });

    for (const compare of [false, true]) {
      test(`retry in the open document from ${compare ? "the comparison" : "the list"}`, async ({ page }) => {
        await page.setViewportSize({ width: 360, height: 844 });
        await page.goto("./news?needs=two_values&refuse=yes");
        const row = page.locator('[data-question^="two_values:"]');
        const key = await row.getAttribute("data-question");
        if (compare) await row.locator("a.need-title").click();
        const source = compare ? page.locator(".news-value").first() : row;
        const cite = source.locator(".news-cite");
        await expect(cite).toHaveAccessibleName(`Паспорт…, ${number}`);
        await expect(cite).toHaveAccessibleDescription("Паспорт канатной дороги");
        await cite.press("Enter");
        const panel = page.locator(".news-document");
        const footer = panel.locator("footer");
        const buttons = footer.locator(".need-actions button");
        const origin = source.locator(compare ? ".news-why" : ".need-text");
        const alert = page.locator(".news-page .need-error[role=alert]");
        const done = page.locator('.news-page [data-done], .news-page [aria-keyshortcuts="Control+Z"]');
        await expect(panel).toHaveAccessibleName("Паспорт канатной дороги");
        await panel.locator(".news-pager button").last().click();
        const pager = panel.locator(".news-pager");
        const place = lang === "ru" ? "Стр. 13 из 36" : "Page 13 of 36";
        await expect(pager).toHaveText(place);
        const ref = "atm:0194a3c0-0000-7000-8000-000000000202";
        for (const attempt of [0, 1]) {
          if (attempt) {
            await page.setViewportSize({ width: 390, height: 844 });
            await page.waitForTimeout(450); // guard.ts holds a press for 400 ms
          }
          const button = buttons.nth(compare ? 0 : attempt);
          await expectRefusal(page, key, button, compare ? ref : attempt ? "right" : "left");
          await expect(footer.getByRole("alert")).toHaveText(failed);
          await expect(alert).toHaveCount(1);
          await expectReadable(alert);
          await expect(button).toBeFocused();
          await expect(button).not.toHaveAttribute("aria-busy", "true");
          await expect(buttons).toHaveText(
            compare ? [lang === "ru" ? "Верно это" : "This is right"] : [`12 ${unit}`, `15 ${unit}`],
          );
          await expect(pager).toHaveText(place);
          await expect(done).toHaveCount(0);
        }
        await page.setViewportSize({ width: 704, height: 844 });
        await expect(footer).toBeHidden();
        await expect(origin.getByRole("alert")).toHaveText(failed);
        await expect(alert).toHaveCount(1);
        await expectReadable(alert);
        await expect(panel.locator("header button")).toBeFocused();
        await page.setViewportSize({ width: 703, height: 844 });
        await expect(footer.getByRole("alert")).toHaveText(failed);
        await expect(alert).toHaveCount(1);
        await expect(pager).toHaveText(place);
        await page.keyboard.press("Escape");
        await expect(panel).toBeHidden();
        await expect(cite).toBeFocused();
        await expect(origin.getByRole("alert")).toHaveText(failed);
        await expect(alert).toHaveCount(1);
      });
    }
  });
}

test("the remaining file count follows the visible names on resize", async ({ page }) => {
  await page.goto("./news?needs=crowded");
  const group = page.locator('[data-question^="file:g:"]');
  const files = group.locator(".news-files > span:visible");
  const rest = group.locator(".news-files ~ span:visible");
  await expect(group.locator("button.need-title")).toHaveAccessibleName("Claude Code просит файлы: 4");
  for (const width of [1440, 1024, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    const phone = width < 640;
    await expect(files).toHaveCount(phone ? 1 : 3);
    await expect(files.first().locator(":scope > :first-child")).toHaveText("Акт испытаний.pdf");
    await expect(rest).toHaveText(phone ? "и ещё 3" : "и ещё 1");
    const sizes = await files.evaluateAll((all) =>
      all.map((el) => ({ visible: el.clientWidth, overflow: el.scrollWidth - el.clientWidth })),
    );
    for (const size of sizes) {
      expect(size.visible).toBeGreaterThan(30);
      if (width !== 1024) expect(size.overflow).toBeLessThanOrEqual(1);
    }
    expect(await rest.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test("the last dot before an ellipsis disappears only when the file name is cut", async ({ page }) => {
  const name = "Смета.версия...2026.xlsx..";
  await renameInNeeds(page, "Акт испытаний.pdf", name);
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto("./news?needs=crowded");
  const group = page.locator('[data-question^="file:g:"]');
  const files = group.locator(".news-files > span:visible");
  const file = files.first();
  const original = file.locator(":scope > :first-child");
  const shown = file.locator(":scope > :last-child");
  const rest = group.locator(".news-files ~ span:visible");
  await expect(files).toHaveCount(3);
  await expect(original).toHaveText(name);
  await page.evaluate(async () => void (await document.fonts.ready));
  // Fit the dot(s) and ellipsis, leaving too little room for the first letter that follows.
  for (const prefix of ["Смета.", "Смета.версия..."]) {
    await file.evaluate((el, prefix) => {
      const source = el.firstElementChild?.firstChild;
      const end = el.lastElementChild?.lastElementChild;
      if (!source || !end) throw new Error("Missing file name or ending");
      const range = document.createRange();
      range.setStart(source, 0);
      range.setEnd(source, prefix.length);
      const before = range.getBoundingClientRect().width;
      range.setEnd(source, prefix.length + 1);
      const after = range.getBoundingClientRect().width;
      const width = (before + after) / 2 + end.getBoundingClientRect().width;
      (el as HTMLElement).style.flex = `0 0 ${width}px`;
    }, prefix);
    await expect(shown).toHaveText(`${prefix.replace(/\.+$/, "")}…`);
    await expectReadable(shown);
    await expectReadable(shown.locator("span"));
    await expect(rest).toHaveText("и ещё 1");
    await expectReadable(rest);
  }
  await file.evaluate((el) => (el as HTMLElement).style.removeProperty("flex"));
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(files).toHaveCount(1);
  await expect(shown).toBeHidden();
  await expect(original).toHaveText(name);
  await expectReadable(original);
  await expect(rest).toHaveText("и ещё 3");
});

test("a document link keeps the same spacing in either order", async ({ page }) => {
  const name = "SP_50.13330.2012_Teplovaya_zaschita_zdaniy.pdf";
  await renameInNeeds(page, "Паспорт канатной дороги", name);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./news?needs=three");
  const row = page.locator('[data-question^="refuted:"], [data-question^="two_values:"]').first();
  const facts = row.locator(".need-fact > [data-name]");
  await expect(facts).toHaveCount(2);
  const cite = row.locator(".news-cite");
  await expectValueSpacing(row);
  await citationTarget(cite, 44);
  const short = cite.locator(".news-short");
  const shown = short.locator(".news-fit[data-cut] > :last-child");
  await expect(shown).toHaveText(/^SP_.+…,$/);
  await expect(cite).toHaveAccessibleName(`${await shown.innerText()} стр. 3`);
  await expect(cite).toHaveAccessibleDescription(name);
  expect(await cite.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const actions = row.locator(":scope > .need-actions");
  expect((await actions.boundingBox())?.y).toBeCloseTo(
    await cite.evaluate((el) => el.getBoundingClientRect().bottom),
    0,
  );
  // the name gives way, never the value beside it
  const value = row.locator(".need-fact:has(.news-cite) > [data-name]");
  expect(await value.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.goto("./news?needs=two_values");
  await expect(facts).toHaveCount(2);
  await expectValueSpacing(row);
  const link = await citationTarget(cite, 44);
  const headingEnd = await row.locator("h2").evaluate((el) => el.getBoundingClientRect().bottom);
  const factsEnd = await row.locator(".need-facts").evaluate((el) => el.getBoundingClientRect().bottom);
  expect(link.y).toBeCloseTo(headingEnd, 0);
  expect((await short.boundingBox())?.y).toBeCloseTo(link.y + 12, 0);
  expect(link.y + link.height).toBeLessThanOrEqual(factsEnd);
  expect((await facts.last().boundingBox())?.y).toBeCloseTo(link.y + link.height, 0);
});

for (const width of [360, 390]) {
  test(`a tap on the first answer misses the second citation at ${width}`, async ({ page, isMobile }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("./news?needs=three&refuse=yes");
    const row = page.locator('[data-question^="refuted:"]');
    const key = await row.getAttribute("data-question");
    const cite = row.locator(".news-cite");
    const first = row.locator(".need-fact > [data-name]").first();
    const panel = page.locator(".news-document");
    const press = (x: number, y: number) => (isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    for (const refused of [false, true]) {
      if (refused) {
        await expectRefusal(page, key, row.locator(":scope > .need-actions button").last(), "right");
        await expect(row.getByRole("alert")).toHaveText("Не получилось");
      }
      await expectValueSpacing(row);
      await expectReadable(first);
      await row.locator("a.need-title").press("Tab");
      await expect(cite).toBeFocused();
      await expect(cite).toHaveCSS("outline-style", "solid");
      const link = await citationTarget(cite, 44);
      const plain = await first.boundingBox();
      if (!plain) throw new Error("Missing first value");
      expect(link.y).toBeGreaterThanOrEqual(plain.y + plain.height);
      const left = Math.max(plain.x, link.x);
      const right = Math.min(plain.x + plain.width, link.x + link.width);
      expect(right).toBeGreaterThan(left);
      const x = (left + right) / 2;
      const y = plain.y + plain.height - 3;
      const hit = await first.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), { x, y });
      expect(hit).toBe(true);
      await press(x, y);
      await expect(panel).toBeHidden();
      expect((await first.boundingBox())?.y).toBeCloseTo(plain.y, 0);
      await press(link.x + link.width / 2, refused ? link.y + link.height - 3 : link.y + 3);
      await expect(panel).toHaveAccessibleName("Паспорт канатной дороги");
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(cite).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(panel).toHaveAccessibleName("Паспорт канатной дороги");
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await expect(cite).toBeFocused();
    }
  });
}

for (const brief of [false, true]) {
  test(`a long first word keeps the comma next to the ellipsis (brief: ${brief})`, async ({ page }) => {
    const word = `SP_${"50.13330.2012_Teplovaya_zaschita_zdaniy_".repeat(4)}2026.pdf`;
    const name = brief ? `${word} приложение` : word;
    await renameInNeeds(page, "Паспорт канатной дороги", name);
    await page.goto(brief ? "./news?needs=crowded" : "./news?needs=two_values");
    const selector = brief ? ".news-cite[data-brief]" : ".news-cite";
    const cite = page.locator(selector);
    const number = brief ? "стр. 33" : "стр. 12";
    let narrow = 0;
    for (const width of [360, 390, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await cite.scrollIntoViewIfNeeded();
      await page.evaluate(async () => void (await document.fonts.ready));
      const pageNumber = cite.locator(".news-page-number");
      await expect(pageNumber).toHaveText(number);
      await expectReadable(pageNumber);
      await expect(cite.locator("svg")).toBeInViewport({ ratio: 0.99 });
      if (width === 1440 && !brief) {
        await expect(cite.locator(".news-short")).toBeHidden();
        await expect(cite.locator("[data-name]")).toHaveText(name);
        await expect(cite).toHaveAccessibleName(`${name} ${number}`);
        await expect(cite).toHaveAccessibleDescription("");
        continue;
      }
      const shown = cite.locator(".news-fit[data-cut] > :last-child");
      await expect(shown).toHaveText(/^SP_.+[^.\s…]…,$/);
      // The old cut can still fit after widening. Wait until even the next letter would not fit.
      await expect
        .poll(() =>
          shown.evaluate((el) => {
            const room = el.parentElement;
            const original = el.previousElementSibling?.firstChild;
            const ending = el.lastElementChild;
            if (!room || !original?.textContent || !ending) return false;
            const length = (el.textContent ?? "").slice(0, -2).length;
            const next = original.textContent.slice(length).search(/[^.]/);
            if (next < 0) return false;
            const range = document.createRange();
            range.setStart(original, 0);
            range.setEnd(original, length + next + 1);
            const longer = range.getBoundingClientRect().width + ending.getBoundingClientRect().width;
            const available = room.getBoundingClientRect().width;
            return el.getBoundingClientRect().width <= available + 1 && longer > available;
          }),
        )
        .toBe(true);
      await expectReadable(shown);
      const ending = shown.locator("span");
      await expect(ending).toHaveText("…,");
      await expectReadable(ending);
      const caption = await shown.innerText();
      await expect(cite).toHaveAccessibleName(`${caption} ${number}`);
      await expect(cite).toHaveAccessibleDescription(name);
      const prefix = caption.slice(0, -2);
      expect(word.startsWith(prefix)).toBe(true);
      if (width === 360) {
        narrow = prefix.length;
        const audit = await new AxeBuilder({ page })
          .include(selector)
          .withRules(["label-content-name-mismatch"])
          .analyze();
        expect(audit.violations).toEqual([]);
      }
      if (width === 390) expect(prefix.length).toBeGreaterThan(narrow);
    }
  });
}

test("the long name of one document cuts neither value on the line", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("./news?needs=documents");
  const facts = page.locator('.need-fact[data-as="value"]');
  await expect(facts).toHaveCount(2);
  const name = facts.first().locator(".news-cite [data-name]");
  await name.evaluate((el) => {
    el.textContent = "Приказ о движении кабин ".repeat(9);
  });
  const beyond = await facts.evaluateAll((all) =>
    all.map((el) => {
      const value = el.querySelector(":scope > [data-name]");
      return (value?.getBoundingClientRect().right ?? 0) - el.getBoundingClientRect().right;
    }),
  );
  expect(Math.max(...beyond)).toBeLessThanOrEqual(1);
});

test("a long title gives way to the value and the document beside it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("./news?needs=two_values");
  const title = page.locator(".need-fact:not([data-as]) > [data-name]");
  await expect(title).toHaveCount(1);
  await title.evaluate((el) => {
    el.textContent = `15 м/с – ${"Когда останавливать кабины ".repeat(6)}`;
  });
  const fact = page.locator('.need-fact[data-as="value"]');
  const beyond = await fact.evaluate((el) => {
    const value = el.querySelector(":scope > [data-name]");
    return (value?.getBoundingClientRect().right ?? 0) - el.getBoundingClientRect().right;
  });
  expect(beyond).toBeLessThanOrEqual(1);
  const cite = fact.locator(".news-cite");
  expect((await cite.boundingBox())?.width).toBeGreaterThanOrEqual(44);
  await expect(cite.locator(".news-page-number")).toHaveText("стр. 12");
  await expect(cite.locator(".news-short")).toBeHidden();
  await expect(cite).toHaveAccessibleName("Паспорт канатной дороги стр. 12");
  expect(await cite.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(cite.locator(".news-short")).toBeVisible();
  await expect(cite.locator(".news-fit:not([data-cut]) > :first-child")).toHaveText("Паспорт…,");
  await expect(cite).toHaveAccessibleName("Паспорт…, стр. 12");
  await expect(cite).toHaveAccessibleDescription("Паспорт канатной дороги");
});

test("a long quote is read whole, and the link to its document stands whole under it", async ({ page }) => {
  const words = "Кабины моет щёточная установка нижней станции. ".repeat(6).trim();
  for (const width of [390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("./news?needs=crowded");
    const fact = page.locator('.need-fact[data-as="quote"]').first();
    const quote = fact.locator(":scope > [data-name]");
    await quote.evaluate((el, text) => {
      el.textContent = text;
    }, `«${words}»`);
    for (const box of [quote, fact, fact.locator("..")]) {
      expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(await box.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    }
    const cite = fact.locator(".news-cite");
    await expect(cite).toHaveAccessibleName("Паспорт…, стр. 33");
    await expect(cite).toHaveAccessibleDescription("Паспорт канатной дороги");
    const [above, link] = [await quote.boundingBox(), await cite.boundingBox()];
    if (!above || !link) throw new Error("Missing quote or link");
    expect(link.y).toBeGreaterThanOrEqual(above.y + above.height - 1);
    // the arrow is the last of it
    const arrow = await cite.locator("svg").boundingBox();
    expect((arrow?.x ?? width) + (arrow?.width ?? 0)).toBeLessThanOrEqual(link.x + link.width + 1);
    expect(link.width).toBeGreaterThanOrEqual(44);
    if (width === 390) expect(link.height).toBeGreaterThanOrEqual(44);
  }
});

test("each citation opens its own document and Escape returns to its name", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./news?needs=documents&refuse=yes");
  const row = page.locator('[data-question^="two_values:"]');
  const key = await row.getAttribute("data-question");
  const links = row.locator(".news-cite");
  for (const [name, words] of [
    ["Приказ", "до 12 м/с"],
    ["Памятка", "остановка при 15 м/с"],
  ] as const) {
    if (name === "Памятка") {
      await expectRefusal(page, key, row.locator(":scope > .need-actions button").first(), "left");
      await expect(row.getByRole("alert")).toHaveText("Не получилось");
      await page.setViewportSize({ width: 360, height: 844 });
    }
    await expectValueSpacing(row, 2);
    const first = await citationTarget(links.first(), 32);
    const second = await citationTarget(links.last(), 32);
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
    const cite = page.getByRole("button", { name: new RegExp("^" + name) });
    await cite.click();
    const document = page.locator(".news-document");
    await expect(document).toHaveAccessibleName(name);
    await expect(document).toContainText(words);
    await page.keyboard.press("Escape");
    await expect(document).toBeHidden();
    await expect(cite).toBeFocused();
  }
});

test("pressing a choice twice still answers just one question", async ({ page, isMobile }) => {
  test.skip(isMobile, "keyboard on the desktop");
  await page.goto("./news?needs=crowded");
  const group = page.locator('[data-question^="edit:g:"]');
  await group.locator(".need-title").first().click();
  const child = group.locator(".need-child").first();
  await child.focus();
  await page.waitForTimeout(450);
  await page.keyboard.press("2");
  await page.keyboard.press("2");
  await expect(child.getByRole("button", { name: "Отменить" })).toBeFocused();
  await expect(group.locator(".need-child[data-done]")).toHaveCount(1);
  await page.waitForTimeout(450);
  await page.keyboard.press("Control+z");
  await expect(group.locator(".need-child[data-done]")).toHaveCount(0);
});
