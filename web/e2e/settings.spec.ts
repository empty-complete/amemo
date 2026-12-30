// The settings on the sample: the one grid of their rows (features/settings/rows.css) and their round signs measured
// in the browser, the list and the place by turns on a phone, and axe over the places finished in the new look.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { PLACES } from "../src/features/settings/places";
import { openPlace, still } from "./settings";

/** Every place and page of the person of their own amemo; «Команда» is on a team server only. */
const OPEN = PLACES.filter((x) => x.id !== "team").flatMap((x) => [
  x.id as string,
  ...x.pages.map((p) => `${x.id}/${p.id}`),
]);
/** The insides of the other places keep their old buttons until their own parts of the redesign. */
const FINISHED = OPEN.filter((x) => /^(profile|storage|atoms|documents|apps|keeper|general)/.test(x));

/** The sample as the person of the app on this computer: every row that can be there is there. */
const seed = (page: Page, theme = "light") =>
  page.addInitScript((value) => {
    localStorage.setItem("amemo.theme", value);
    if (!sessionStorage.getItem("amemo.mock.db"))
      sessionStorage.setItem("amemo.mock.db", JSON.stringify({ session: { local: true } }));
  }, theme);

const loaded = (place: Locator) => expect(place.getByRole("status", { name: "Загрузка" })).toHaveCount(0);

/** What of the open page is off the grid, in words; an empty list when all is well. */
const offGrid = (sheet: Locator, finished: boolean) =>
  sheet.evaluate((el, strict) => {
    const out: string[] = [];
    const page = el.querySelector(".setview__page");
    const body = el.querySelector(".setview__body");
    if (!page || !body) return ["no page"];
    const box = (x: Element) => x.getBoundingClientRect();
    const near = (a: number, b: number) => Math.abs(a - b) <= 0.55;
    const name = (x: Element) => (x.textContent ?? "").trim().slice(0, 40);
    const say = (x: Element, words: string) => out.push(`${name(x)}: ${words}`);
    const all = (scope: Element, selector: string) => [...scope.querySelectorAll(selector)];
    /** How many lines the words of an element take. */
    const lines = (x: Element) => {
      const words = document.createTreeWalker(x, NodeFilter.SHOW_TEXT);
      const tops: number[] = [];
      while (words.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(words.currentNode);
        for (const { top, width } of range.getClientRects())
          if (width > 1 && !tops.some((y) => Math.abs(y - top) < 6)) tops.push(top);
      }
      return tops.length;
    };
    const wide = box(page).width >= 608;
    const phone = window.matchMedia("(max-width: 40rem)").matches;
    const high = phone ? 44 : 32;
    if (body.scrollWidth > body.clientWidth) out.push("the page scrolls sideways");
    for (const x of all(el, "h2:not(.sr-only), .setpage__back"))
      if (lines(x) > 1) say(x, `${lines(x)} lines`);

    const edge = box(page).right;
    // On a page with «…» the buttons and fields end one cell before the edge, beside the menu column.
    const tail = page.querySelector(".setitem:has(.setitem__act > .button) .setitem__menu");
    const beside = tail && box(tail).width > 0 && (box(page).width >= 480 || tail.closest("[data-short]"));
    const paired = page.querySelector(
      ".settings__ctl > .button:not(.button--icon-only):has(~ .button--icon-only[aria-haspopup])",
    );
    const controlEdge =
      paired && box(page).width >= 480
        ? box(paired).right
        : tail && beside && tail.parentElement
          ? box(tail).left - Number.parseFloat(getComputedStyle(tail.parentElement).columnGap)
          : edge;
    for (const row of all(page, ".setgroup__rows > .settings__row, .setlist > li")) {
      if (!near(box(row).right, edge)) say(row, `the row ends at ${box(row).right}, not ${edge}`);
      if (!strict) continue;
      const least = row.closest("[data-dense]") ? 40 : 56;
      if (box(row).height < least - 0.5) say(row, `${box(row).height} high`);
      // On a phone a name may wrap, but no part of it may be clipped.
      if (phone) {
        for (const x of all(row, ".setitem__name > :first-child, .setitem__note"))
          if (x.scrollWidth > x.clientWidth) say(x, "name or note cut short");
      }
      const most = (x: Element) => (phone && x.closest("[data-short]") && !x.matches(".button") ? 2 : 1);
      const names = phone ? "" : ", .setitem__name > :first-child";
      for (const x of all(row, `.settings__label:not([data-lines]), .button${names}`))
        if (lines(x) > most(x)) say(x, `${lines(x)} lines`);
      // the last cell of a list touches the edge; a control does, and so does every line it takes on a phone
      const cells = all(row, ".setitem__act, .setitem__menu").map(box);
      const ends = cells.filter((cell) => cell.width).map((cell) => cell.right);
      if (ends.length && !near(Math.max(...ends), edge))
        say(row, `the last cell ends at ${Math.max(...ends)}, not ${edge}`);
      for (const last of all(row, ".settings__ctl > :last-child:not([aria-haspopup])"))
        if (!near(box(last).right, controlEdge))
          say(row, `the control ends at ${box(last).right}, not ${controlEdge}`);
      for (const x of all(row, ".infotip__btn")) {
        const ring = box(x.querySelector(".roundsign") ?? x);
        const target = box(x);
        if (!near(ring.width, 20) || !near(ring.height, 20)) say(row, `a sign of ${ring.width}`);
        if (
          !near(ring.x + ring.width / 2, target.x + target.width / 2) ||
          !near(ring.y + ring.height / 2, target.y + target.height / 2)
        )
          say(row, "the sign is not in the middle of its button");
      }
      const controls = ".button:not(.button--icon-only), .uisel, .fld, .react-aria-ComboBox";
      for (const x of all(row, `:is(.settings__ctl, .setitem__act) > :is(${controls})`)) {
        const { width, height } = box(x);
        if (!near(height, high)) say(row, `a control ${height} high`);
        // a cell or a line; under 608 px a line takes the whole width
        if (wide && !near(width, 168) && !near(width, 344)) say(row, `a control ${width} wide`);
        const line = x.matches(".fld, .react-aria-ComboBox, .uisel--line");
        if (phone && !line && x.matches(".settings__ctl > :only-child") && !near(width, 168))
          say(row, `a cell ${width} wide`);
        if (line && !near(width, wide ? 344 : box(page).width)) say(row, `a line ${width} wide`);
      }
    }
    // one line between two rows, none over the first and none after the last
    for (const rows of strict ? all(page, ".setgroup__rows") : [])
      all(rows, ":scope > .settings__row").forEach((row, i) => {
        const s = getComputedStyle(row);
        const first = i === 0 && row === rows.firstElementChild;
        if (s.borderTopWidth !== (first ? "0px" : "1px") || s.borderBottomWidth !== "0px")
          say(row, `lines ${s.borderTopWidth} and ${s.borderBottomWidth}`);
      });
    return out;
  }, finished);

/** The sizes of the design: a large screen, a small one, a phone. */
const sizes = (isMobile: boolean) =>
  isMobile
    ? [{ width: 390, height: 844 }]
    : [
        { width: 1440, height: 900 },
        { width: 1024, height: 768 },
      ];

test("every place keeps the grid: one right edge, two widths of a control, readable names", async ({
  page,
  isMobile,
}) => {
  test.setTimeout(120_000);
  await seed(page);
  const edges = new Map(sizes(isMobile).map(({ width }) => [width, new Set<number>()]));
  for (const id of OPEN) {
    const sheet = await openPlace(page, id);
    await loaded(sheet);
    for (const size of sizes(isMobile)) {
      await page.setViewportSize(size);
      await still(page);
      expect(await offGrid(sheet, FINISHED.includes(id)), `${id} at ${size.width}`).toEqual([]);
      const shown = sheet.locator(".setview__page");
      const right = await shown.evaluate((el) => Math.round(el.getBoundingClientRect().right));
      edges.get(size.width)?.add(right);
    }
  }
  // the page itself does not move from one place to the next either
  for (const [width, ends] of edges) expect([...ends], `the right edges at ${width}`).toHaveLength(1);
});

test("People caps long Pass Card descriptions at one line or two on a phone", async ({ page, isMobile }) => {
  await seed(page);
  await page.setViewportSize({ width: isMobile ? 390 : 1440, height: 844 });
  const sheet = await openPlace(page, "profile/people");
  const note = sheet.locator(".people .setitem__note").first();
  await expect(note).toBeVisible();
  const lines = await note.evaluate((el) => {
    el.textContent = "Метеоролог ".repeat(50).slice(0, 500);
    return Math.round(el.clientHeight / Number.parseFloat(getComputedStyle(el).lineHeight));
  });
  expect(lines).toBe(isMobile ? 2 : 1);
  if (!isMobile) await expect(note).toHaveCSS("text-overflow", "ellipsis");
});

const expectBesideOnPhone = async (page: Page, row: Locator) => {
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await still(page);
    const beside = await row.evaluate((el) => {
      const label = el.querySelector(".settings__label")?.getBoundingClientRect();
      const list = el.querySelector(".settings__ctl > .uisel");
      const control = (list ?? el.querySelector(".settings__ctl > :only-child"))?.getBoundingClientRect();
      if (!label || !control || (list && control.width !== 168)) return false;
      const center = (rect: DOMRect) => rect.top + rect.height / 2;
      return label.right <= control.left && Math.abs(center(label) - center(control)) < 1;
    });
    expect(beside, `at ${width}px`).toBe(true);
  }
};

test("the weekly limit without a value keeps its list beside the label on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  const sheet = await openPlace(page, "keeper/usage");
  const row = sheet.locator(".settings__row").filter({ hasText: "Каталисту в неделю" });
  await expect(row.locator(".uisel")).toBeVisible();
  await expect(row.locator(".setvalue")).toHaveCount(0);
  await expectBesideOnPhone(page, row);
  await expect(row.locator(".uisel__field")).toHaveCSS("width", "168px");
  const label = row.locator(".settings__label");
  await expect(label).toHaveAttribute("data-lines", "2");
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await still(page);
    await expect(label).toBeInViewport({ ratio: 1 });
    const layout = await label.evaluate((el) => {
      // Only the name wraps. The tip also contains its hidden explanation.
      const words = el.firstChild;
      const tip = el.querySelector(".infotip__btn")?.getBoundingClientRect();
      if (words?.nodeType !== Node.TEXT_NODE || !tip) throw new Error("Missing weekly label or info button");
      const range = document.createRange();
      range.selectNodeContents(words);
      const lines = [...range.getClientRects()];
      const [first, second] = lines;
      if (!first || !second || lines.length !== 2) throw new Error(`Weekly limit: ${lines.length} lines`);
      const box = el.getBoundingClientRect();
      const step = Number.parseFloat(getComputedStyle(el).lineHeight);
      return {
        text: words.textContent,
        height: box.height,
        step,
        spacing: second.top - first.top,
        fits: lines.every(
          (line) =>
            line.width > 0 &&
            line.left >= box.left &&
            line.right <= tip.left &&
            line.top >= box.top &&
            line.bottom <= box.bottom,
        ),
        overlaps: first.bottom > second.top,
      };
    });
    expect(layout.text).toBe("Каталисту в неделю");
    expect(layout.height).toBe(2 * layout.step);
    expect(layout.spacing).toBe(layout.step);
    expect(layout.fits).toBe(true);
    expect(layout.overlaps).toBe(false);
  }
});

test("a short status fits beside its button in a row that allows long messages", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await page.addInitScript(() => localStorage.setItem("amemo.locale", "en"));
  const sheet = await openPlace(page, "keeper");
  const row = sheet.locator(".settings__row.catalyst__me");
  await expect(row.getByRole("button", { name: "Turn on" })).toBeVisible();
  await expectBesideOnPhone(page, row);
});

test("the weekly limit on a phone puts the name above the value and the list", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  const sheet = await openPlace(page, "keeper/usage");
  await loaded(sheet);
  const layout = await sheet.locator(".setview__body").evaluate((body) => {
    const row = body.appendChild(document.createElement("div"));
    row.className = "settings__row";
    row.dataset.value = "";
    row.innerHTML = `
      <span class="settings__label">Каталисту в неделю</span>
      <span class="setvalue"><span class="catalyst__whole">Доля пока неизвестна</span></span>
      <span class="settings__ctl"><button type="button" class="button">До 10 %</button></span>`;
    const [name, value, list] = [...row.children].map((x) => x.getBoundingClientRect());
    if (!name || !value || !list) return null;
    return {
      full: name.width === row.getBoundingClientRect().width,
      below: list.top >= name.bottom && value.top >= name.bottom,
      beside: value.right <= list.left && value.top < list.bottom && list.top < value.bottom,
    };
  });
  expect(layout).toEqual({ full: true, below: true, beside: true });
});

test("a phone keeps the hint below Retry and the fault for absent or empty values", async ({ page }) => {
  await seed(page);
  const sheet = await openPlace(page, "general");
  await loaded(sheet);
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await still(page);
    const layout = await sheet.locator(".setview__body").evaluate((body) => {
      const row = body.appendChild(document.createElement("div"));
      row.className = "settings__row";
      row.innerHTML = `
        <span class="settings__label">Не принимать виды</span>
        <span class="settings__ctl"><button type="button" class="button">Повторить</button></span>
        <span class="setfault"><span class="roundsign"></span>
          <span class="setfault__words">amemo не отвечает</span></span>
        <small class="settings__hint">Без выделений</small>`;
      const aligned = () => {
        const label = row.querySelector(".settings__label")?.getBoundingClientRect();
        const button = row.querySelector("button")?.getBoundingClientRect();
        const fault = row.querySelector(".setfault")?.getBoundingClientRect();
        const hint = row.querySelector(".settings__hint");
        if (!label || !button || !fault || !hint) return false;
        const line = hint.getBoundingClientRect();
        return (
          fault.left === label.left &&
          fault.top >= label.bottom &&
          fault.right <= button.left &&
          fault.top < button.bottom &&
          button.top < fault.bottom &&
          line.top >= Math.max(fault.bottom, button.bottom) &&
          line.width === label.width &&
          getComputedStyle(hint).paddingInlineEnd === "0px"
        );
      };
      const absent = aligned();
      row.dataset.value = "";
      row.firstElementChild?.insertAdjacentHTML("afterend", '<span class="setvalue"></span>');
      const empty = aligned();
      row.remove();
      return { absent, empty };
    });
    expect(layout).toEqual({ absent: true, empty: true });
  }
});

test("a phone keeps the full style file alert beside Choose", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await seed(page);
  await page.addInitScript(() => localStorage.setItem("amemo.locale", "en"));
  const sheet = await openPlace(page, "documents/library/style");
  const choose = sheet.getByRole("button", { name: "Choose", exact: true });
  const picker = page.waitForEvent("filechooser");
  await choose.press("Enter");
  const name = "JournalOfGlassScienceAndTechnology.csl";
  await (await picker).setFiles({ name, mimeType: "application/xml", buffer: Buffer.from(" ") });
  const error = sheet.getByRole("alert");
  await expect(error).toHaveText(`${name}: this is not a style file`);
  await expect(choose).toBeEnabled();
  const layout = await error.evaluate((el) => {
    const fault = el.getBoundingClientRect();
    const button = el.closest(".settings__row")?.querySelector(".uifile button")?.getBoundingClientRect();
    if (!button) return null;
    const center = (rect: DOMRect) => rect.top + rect.height / 2;
    return {
      beside: fault.right <= button.left && Math.abs(center(fault) - center(button)) < 1,
      fits: el.scrollWidth <= el.clientWidth,
    };
  });
  expect(layout).toEqual({ beside: true, fits: true });
});

test("both outline buttons keep their border in a window footer", async ({ page }) => {
  await seed(page);
  const sheet = await openPlace(page, "general");
  const borders = await sheet.evaluate((el) => {
    const foot = document.createElement("div");
    foot.className = "modal__foot";
    el.append(foot);
    for (const word of ["Back", "Close"]) {
      const button = foot.appendChild(document.createElement("button"));
      button.className = "button button--outline";
      button.textContent = word;
    }
    return [...foot.children].map((button) => getComputedStyle(button).borderTopColor);
  });
  expect(borders[0]).not.toBe("rgba(0, 0, 0, 0)");
  expect(borders[1]).toBe(borders[0]);
});

test("search results line up controls and arrows at the right edge", async ({ page }) => {
  await seed(page);
  await page.goto("./?settings=menu");
  await page.getByRole("searchbox", { name: "Найти настройку" }).fill("вид");
  const list = page.locator(".setview[data-find] .setlist");
  await expect(list.locator(".setitem__menu > svg").first()).toBeVisible();
  await expect(list.locator(".setitem__act > :not(template)").first()).toBeVisible();
  await expect(list.locator(".setitem__act > .uisel").first()).toHaveCSS("width", "168px");
  await expect(list.locator(".setitem__act:has(.settings__switch)").first()).toHaveCSS("width", "40px");
  await still(page);
  const ends = await list.evaluate((el) =>
    [...el.querySelectorAll(".setitem__act:not(:empty), .setitem__menu:not(:empty)")].map((x) =>
      Math.round(el.getBoundingClientRect().right - x.getBoundingClientRect().right),
    ),
  );
  expect([...new Set(ends)]).toEqual([0]);
});

test("a key has its letter mark before the Apps page loads", async ({ page }) => {
  const main = "0193b000-0000-7000-8000-000000000001";
  await page.addInitScript((id) => {
    const key = {
      id: "01900000-0000-7000-8000-0000000000e1",
      kind: "key",
      client_name: "Zed",
      redirect_host: null,
      known: false,
      name_unverified: false,
      agent: "model:cloud-key-1",
      write: true,
      crystals: [id],
      key_tail: "a1b2",
      outside: false,
      outdated: false,
      created_at: "2026-11-03T10:00:00Z",
      last_used_at: null,
    };
    const db = { session: { local: true }, access: { grants: [key], restored: [] } };
    sessionStorage.setItem("amemo.mock.db", JSON.stringify(db));
  }, main);
  const sheet = await openPlace(page, `storage/c-${main}/agents`);
  const mark = sheet.locator(".rights-agents .apps__letter").filter({ hasText: "Z" });
  await expect(mark).toHaveCSS("font-weight", "600");
  const style = await mark.evaluate((el) => {
    const { lineHeight, fontSize } = getComputedStyle(el);
    return { lineHeight, fontSize };
  });
  expect(style.lineHeight).toBe(style.fontSize);
  const apps = await openPlace(page, "apps");
  await expect(apps.locator('.apps [data-place^="key:"] .setitem__note').first()).toBeVisible();
});

test("a framed address scrolls without an ellipsis", async ({ page }) => {
  await seed(page);
  const apps = await openPlace(page, "apps");
  await apps.getByRole("button", { name: "Добавить другое приложение" }).click();
  const form = page.getByRole("dialog", { name: "Другое приложение" });
  await form.getByRole("textbox", { name: "Название" }).fill("Planner");
  await form.getByRole("button", { name: "Создать ключ" }).click();
  const address = page.getByRole("dialog", { name: "Planner" }).getByRole("region", { name: "адрес" });
  await expect(address).toHaveCSS("overflow-x", "auto");
  await expect(address).toHaveCSS("text-overflow", "clip");
});

test("speech and library progress bars have the theme and height of the search bar", async ({ page }) => {
  await seed(page);
  const sheet = await openPlace(page, "general");
  const bars = await sheet.evaluate((el) =>
    ["docset__progress", "speech-progress", "zotero__count"].map((name) => {
      const row = document.createElement("span");
      row.className = name;
      const bar = row.appendChild(document.createElement("progress"));
      bar.value = 0.5;
      el.append(row);
      const style = getComputedStyle(bar);
      const look = [style.appearance, style.height, style.backgroundColor];
      row.remove();
      return look;
    }),
  );
  expect(bars[1]).toEqual(bars[0]);
  expect(bars[2]).toEqual(bars[0]);
});

test("a column stays where it is when a row, a button or the last «…» goes", async ({ page, isMobile }) => {
  await seed(page);
  for (const size of sizes(isMobile)) {
    await page.setViewportSize(size);
    const sheet = await openPlace(page, "general");
    await loaded(sheet);
    // a list as Row.tsx draws it on a page that did not have «…»
    const list = await sheet.locator(".setview__rows").evaluateHandle((rows) => {
      const ul = document.createElement("ul");
      ul.className = "setlist";
      ul.innerHTML = ["one", "two"]
        .map(
          (name) => `<li class="setitem">
            <span class="setitem__text">
              <span class="setitem__name">
                <span>${name}</span><span class="setitem__note">you</span><span class="infotip"></span>
              </span>
            </span>
            <span class="setitem__act"><button type="button" class="button">Open</button></span>
            <span class="setitem__menu">
              <button type="button" class="button button--icon-only" aria-haspopup="menu"></button>
            </span>
          </li>`,
        )
        .join("");
      rows.append(ul);
      return ul;
    });
    await expect(sheet.locator(".setview__page")).toHaveAttribute("data-tail", "");
    const gap = await list.evaluate((ul) => {
      const note = ul.querySelector(".setitem__note");
      const name = note?.previousElementSibling;
      return note && name && note.getBoundingClientRect().left - name.getBoundingClientRect().right;
    });
    expect(gap).toBeCloseTo(4);
    /** The right ends of the controls of the page and of the buttons of the list. */
    const ends = () =>
      sheet.evaluate((el) =>
        [...el.querySelectorAll(".settings__ctl > :last-child, .setlist .setitem__act > .button")].map((x) =>
          Math.round(x.getBoundingClientRect().right),
        ),
      );
    const full = await ends();
    if (!isMobile) expect(new Set(full).size, "buttons and controls end on one line").toBe(1);
    await list.evaluate((ul) => {
      for (const menu of ul.querySelectorAll(".setitem__menu > *")) menu.remove();
    });
    expect(await ends(), "the last «…» goes").toEqual(full);
    await list.evaluate((ul) => ul.lastElementChild?.remove());
    expect(await ends(), "a row goes").toEqual(full.slice(0, -1));
    await sheet
      .locator(".setgroup__rows > .settings__row")
      .first()
      .evaluate((row) => row.setAttribute("style", "display: none"));
    expect((await ends()).slice(1), "the first row of the page goes").toEqual(full.slice(1, -1));
  }
});

for (const theme of ["light", "dark"] as const) {
  test(`the letter of a round sign is in the middle of its ring, ${theme} theme`, async ({ page }) => {
    await seed(page, theme);
    await openPlace(page, "general");
    // eight times as large: half a pixel of the sign is four here
    await page.evaluate(async () => {
      const sheet = document.createElement("div");
      sheet.style.cssText = "position:fixed;inset:0;z-index:9999;background:var(--background);line-height:0";
      sheet.innerHTML = ["info", "warning", "error"]
        .map((tone) => `<span class="roundsign" data-tone="${tone}" style="zoom:8"></span><br>`)
        .join("");
      document.body.append(sheet);
      await document.fonts.load('20px "amemo Marks"', "!i");
    });
    for (const tone of ["info", "warning", "error"]) {
      const shot = await page.locator(`body > div > .roundsign[data-tone="${tone}"]`).screenshot();
      const off = await page.evaluate(async (data) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const { width, height } = img;
        const canvas = document.createElement("canvas");
        Object.assign(canvas, { width, height });
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0);
        const { data: px } = ctx.getImageData(0, 0, width, height);
        const color = (x: number, y: number) => {
          const at = (y * width + x) * 4;
          return [...px.subarray(at, at + 3)];
        };
        const ground = color(Math.round(width / 4), Math.round(height / 2));
        const ink = { left: width, right: 0, top: height, bottom: 0 };
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            // inside of the ring only
            if (Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2) > width * 0.4) continue;
            const far = color(x, y).reduce((sum, c, i) => sum + Math.abs(c - (ground[i] ?? 0)), 0);
            if (far < 120) continue;
            ink.left = Math.min(ink.left, x);
            ink.right = Math.max(ink.right, x + 1);
            ink.top = Math.min(ink.top, y);
            ink.bottom = Math.max(ink.bottom, y + 1);
          }
        // in pixels of a sign of 20: how high the letter is, how far its middle is from the middle of the ring
        const one = width / 20;
        return {
          high: Math.round((ink.bottom - ink.top) / one),
          x: Math.abs(ink.left + ink.right - width) / 2 / one,
          y: Math.abs(ink.top + ink.bottom - height) / 2 / one,
        };
      }, shot.toString("base64"));
      expect(off?.high, tone).toBe(10);
      expect(off?.x, tone).toBeLessThanOrEqual(0.5);
      expect(off?.y, tone).toBeLessThanOrEqual(0.5);
    }
  });
}

test("the table of keys has one line between two rows", async ({ page }) => {
  const keys = await openPlace(page, "general/keys");
  const groups = await keys.locator(".settings__keys").evaluateAll((tables) =>
    tables.map((table) =>
      [...table.querySelectorAll("tr")].map((tr) =>
        [...tr.children].map((td) => {
          const s = getComputedStyle(td);
          return `${s.borderTopWidth}/${s.borderBottomWidth}`;
        }),
      ),
    ),
  );
  expect(groups.length).toBeGreaterThan(1);
  for (const [first, ...rows] of groups) {
    expect(first).toEqual(["0px/0px", "0px/0px"]);
    for (const row of rows) expect(row).toEqual(["1px/0px", "1px/0px"]);
  }
});

test("the mark of the menu goes to the chosen row", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has no mark: the list is not beside the place");
  await openPlace(page, "profile");
  const row = page.locator('.setwin [data-sec="general"]');
  await row.click();
  await still(page);
  const mark = await page.locator(".setwin .setview__mark").boundingBox();
  const at = await row.boundingBox();
  for (const side of ["x", "y", "width", "height"] as const)
    expect(Math.abs((mark?.[side] ?? 0) - (at?.[side] ?? -9)), side).toBeLessThanOrEqual(1);
});

test("on a phone the list and the place are shown by turns", async ({ page, isMobile }) => {
  test.skip(!isMobile, "a wide window shows both");
  await page.goto("./?settings=menu");
  const win = page.getByRole("dialog", { name: "Настройки" });
  const general = win.getByRole("button", { name: "Общие", exact: true });
  const place = page.locator(".setwin .setview__sheet");
  await expect(general).toBeVisible();
  await expect(place).toBeHidden();

  await general.click();
  await expect(place).toBeVisible();
  await expect(general).toBeHidden();
  await expect(place.getByRole("button", { name: "Сочетания клавиш" })).toHaveCount(0);
  await place.getByRole("button", { name: /^Диктовка/ }).click();
  await expect(place.getByRole("heading", { name: "Диктовка" })).toBeVisible();
  await place.getByRole("button", { name: "Общие", exact: true }).click();
  await expect(place.getByRole("button", { name: /^Диктовка/ })).toBeFocused();

  await win.getByRole("button", { name: "Настройки", exact: true }).click();
  await expect(place).toBeHidden();
  await expect(general).toBeFocused();
});

for (const theme of ["light", "dark"] as const) {
  test(`no axe violations in the finished places, ${theme} theme`, async ({ page }) => {
    test.setTimeout(120_000);
    await seed(page, theme);
    for (const id of FINISHED) {
      const place = await openPlace(page, id);
      await loaded(place);
      const r = await new AxeBuilder({ page }).include(".setwin").analyze();
      const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(
        bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
        id,
      ).toEqual([]);
    }
  });
}
