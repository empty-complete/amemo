// Scenes of tools/ui-review.mjs for the one panel of a record (src/features/record/Beside.tsx, src/features/versions/
// Desk.tsx): its three names, how it folds and goes along to the next record, the versions of three places with the
// one line between them, forty versions, a deed over a text that is not saved yet, the card of a phone. On a computer
// each state stands twice: the panel is 400 wide, and 320 in a window of 1024. The numbers begin at 192.
const EVAC = "Как снимать людей с кабины";
const evacText = ({ people = "по одному", minutes = "пяти", things = "", wind = 0 }) =>
  [
    `Если дорога встала, людей снимают ${people}, начиная с нижней кабины.`,
    "Спасатель поднимается по опоре, закрепляет спусковое устройство на раме кабины и опускает человека на " +
      `землю. На каждого уходит около ${minutes} минут.`,
    `Дети до десяти лет спускаются вместе со взрослым.${things}`,
    ...(wind ? [`При ветре сильнее ${wind} м/с спуск не начинают, а ждут запасного привода.`] : []),
  ].join("\n\n");
const THINGS = " Тяжёлые вещи остаются в кабине.";
/** The text of each version by its line and its number: every one changes something in the one before it. */
const EVAC_TEXTS = {
  mine: [
    { minutes: "шести" },
    {},
    { things: THINGS },
    { things: THINGS, minutes: "четырёх" },
    { things: THINGS, minutes: "четырёх", people: "по двое", wind: 12 },
  ],
  lab: [
    { things: THINGS, wind: 15 },
    { things: THINGS, wind: 15, minutes: "четырёх" },
    { things: THINGS, wind: 12, minutes: "четырёх" },
  ],
  petr: [{ things: THINGS, wind: 10 }],
};

const TIMES = "Расписание рейсов";
/** A long text whose change stands far below: the first train of the evening is another one in every version. */
const timesText = (i) =>
  [
    "Первая кабина уходит в 7:00, последняя в 20:30. В туман и при сильном ветре рейсы отменяют.",
    ...Array.from(
      { length: 11 },
      (_, h) =>
        `С ${h + 7}:00 до ${h + 8}:00 кабины идут каждые ${h % 3 ? 10 : 7} минут. Оператор на нижней ` +
        "станции считает людей и записывает число в журнал.",
    ),
    `Вечером первая кабина уходит в 18:${String(i + 10).padStart(2, "0")}, дальше по одной в четверть часа.`,
    "Группы больше двадцати человек звонят накануне.",
  ].join("\n\n");

export default ({ base, t, shot, box, json, phone, open, versionRows, versions, page: kit }) => {
  const { id, node, line, at, crystals, other, fake } = versions;
  const { made, atom, ru, link, serve, show, write, WAY, ABOUT_WAY, LINKS, KINDS } = kit;
  const [LAB, FIELD] = crystals;
  const person = (n, name) => ({ agent: `person:made-${n}`, uid: made(30 + n), name, others: false });
  const MIKHAIL = person(1, "Михаил Орлов");
  const IRINA = person(2, "Ирина Ким");
  const OLEG = person(3, "Олег Рябов");
  const AGENT = { name: null, others: false, agent: "model:claude-code" };

  /** Three places of one text: my line, that of a crystal which went off from it, and a proposal to that crystal. */
  const evacGraph = (taken) => (ref) => {
    const can = ["take"];
    const nodes = [
      node(id(0x13), "lab", 3, [id(0x12)], 2, { who: MIKHAIL, current: true, can: ["take", "merge"] }),
      node(id(5), "mine", 5, [id(4)], 20, taken ? { can } : { current: true }),
      node(id(0x12), "lab", 2, [id(0x11)], 44, { who: { ...AGENT, name: MIKHAIL.name }, can }),
      node(id(4), "mine", 4, [id(3)], 68, { can }),
      node(id(0x21), "petr", 1, [id(0x11)], 90, {
        who: IRINA,
        current: true,
        proposal: made(60),
        can: ["merge", "branch"],
      }),
      node(id(0x11), "lab", 1, [id(3)], 118, { who: MIKHAIL, can }),
      node(id(3), "mine", 3, [id(2)], 240, { can }),
      node(id(2), "mine", 2, [id(1)], 400, { who: AGENT, can }),
      node(id(1), "mine", 1, [], 900, { who: AGENT, event: { kind: "created" }, can }),
    ];
    const from = { id: id(0x13), at: at(2) };
    const event = { kind: "taken", from };
    if (taken) nodes.unshift(node(id(6), "mine", 6, [id(5)], 0, { current: true, event }));
    const head = id(taken ? 6 : 5);
    return {
      shown: head,
      versions: [
        line("mine", "own", null, head, { ref }),
        line("lab", "cloud", LAB, id(0x13)),
        line("petr", "branch", LAB, id(0x21), { who: IRINA, state: "suggested_other" }),
      ],
      nodes,
      next: null,
      shortened: false,
      server: "ok",
    };
  };

  /** Forty versions of three places: two crystals that went off and were joined (ml: mine with that of lab), a proposal
   * that waits (p), and one that was not accepted (o). Oldest first here; the answer has the newest first. */
  const STEPS = "m m m m m m m m l m l o ml m f m m m m m l f mf m l p ml m m m m m l m m m m m m l";
  const FORTY = STEPS.split(" ");
  const LINES = { m: "mine", l: "lab", f: "field", p: "petr", o: "olga" };
  const WHO = { lab: MIKHAIL, field: OLEG, petr: IRINA, olga: IRINA };
  const timesNodes = () => {
    const head = {};
    const count = {};
    const nodes = FORTY.map((step, i) => {
      const [own, joined] = [...step].map((x) => LINES[x]);
      const off = own === "petr" || own === "olga" ? "lab" : "mine";
      const parents = [head[own] ?? head[off], joined && head[joined]].filter(Boolean);
      count[own] = (count[own] ?? 0) + 1;
      head[own] = id(0x40 + i);
      return node(head[own], own, count[own], parents, 3 + (FORTY.length - 1 - i) * 21, {
        ...(WHO[own] ? { who: WHO[own] } : {}),
        ...(own === "petr" ? { proposal: made(62) } : {}),
        ...(own === "olga" ? { event: { kind: "declined" } } : {}),
        ...(joined ? { event: { kind: "merge" } } : {}),
        ...(i ? {} : { event: { kind: "created" } }),
        can: own === "petr" ? ["accept", "branch"] : ["take"],
      });
    });
    for (const n of nodes) if (n.id === head[n.line] && n.line !== "olga") n.current = true;
    return { nodes: nodes.reverse(), head };
  };
  const { nodes: FORTY_NODES, head: HEAD } = timesNodes();
  const timesGraph = (ref) => ({
    shown: HEAD.mine,
    versions: [
      line("mine", "own", null, HEAD.mine, { ref }),
      line("lab", "cloud", LAB, HEAD.lab, { state: "newer" }),
      line("field", "cloud", FIELD, HEAD.field, { state: "same" }),
      line("petr", "branch", LAB, HEAD.petr, { who: IRINA, state: "suggested_other" }),
      line("olga", "branch", LAB, HEAD.olga, { who: IRINA, state: "suggested_other" }),
    ],
    nodes: FORTY_NODES,
    next: null,
    shortened: false,
    server: "ok",
  });

  /** What every invented record begins with. */
  const MADE = atom(0).slice(0, -3);
  const evac = atom(50);
  const way = atom(51);
  const times = atom(52);
  const evacPayload = (is) => ({
    kind: "method",
    label: ru(EVAC),
    body: ru(evacText(is)),
    about: [way],
    tags: ["безопасность"],
  });
  /** The method with its thing, its source and its versions; the answer changes with `now`. */
  const serveEvac = async (page, state = "apart_same") => {
    const said = {
      apart_same: { head: id(0x13), who: MIKHAIL, at: at(2) },
      suggested_other: { head: id(0x21), suggested: id(0x21), who: IRINA, at: at(90) },
    };
    const st = { graph: evacGraph(false) };
    const now = {
      // a page of the sample stands as the source, without its quote, which speaks of a sensor
      like: "Погрешность влажности В-2",
      payload: evacPayload(EVAC_TEXTS.mine[4]),
      texts: (of, n) => evacPayload(EVAC_TEXTS[of][n - 1] ?? {}),
      view: (real) => ({
        revision: 5,
        revision_id: id(5),
        recorded_at: at(20),
        folder: "Безопасность",
        // the writer of the version that stands: the same person as in the rows beside the text
        agent: "person:owner",
        person: { uid: made(30), name: "Мария Лунина" },
        credit: undefined,
        about: [{ ref: way, label: WAY, kind: "artifact" }],
        version_count: 9,
        versions: other(now.state, said[now.state])(),
        sources: real.sources.slice(0, 1).map((s) => ({ ...s, quote: null })),
        ...now.over,
      }),
      links: [
        link("depends_on", "out", { ref: atom(53), label: "Запасной привод", kind: "artifact" }),
        link("depends_on", "out", { ref: atom(54), label: "Ветер для остановки", kind: "parameter" }),
      ],
      state,
    };
    await fake(page, evac, st);
    await serve(page, evac, now);
    // two of its neighbours are linked with each other
    await page.route(
      (url) => url.pathname === "/api/v1/graph" && (url.searchParams.get("ref") ?? "").startsWith(MADE),
      (route) => json(route, { nodes: [], edges: [{ src: atom(53), dst: way, rel: "part_of" }] }),
    );
    return { now, st };
  };
  const serveWay = async (page) => {
    await fake(page, way, { graph: evacGraph(false) });
    await serve(page, way, {
      payload: { kind: "artifact", label: ru(WAY), description: ru(ABOUT_WAY), codes: ["КД-7"] },
      view: { version_count: 9, revision: 5, revision_id: id(5) },
      links: LINKS,
      kinds: KINDS,
    });
  };
  const serveTimes = async (page) => {
    const payloadOf = (i) => ({ kind: "note", label: ru(TIMES), body: ru(timesText(i)), tags: ["смены"] });
    const index = (of, n) => FORTY_NODES.findIndex((x) => x.line === of && x.n === n);
    const own = FORTY_NODES.find((x) => x.id === HEAD.mine);
    const now = {
      payload: payloadOf(index("mine", own.n)),
      texts: (of, n) => payloadOf(index(of, n)),
      view: {
        revision: own.n,
        revision_id: HEAD.mine,
        recorded_at: own.at,
        version_count: 40,
        versions: other("newer", { head: HEAD.lab, who: MIKHAIL, at: at(3) })(),
      },
    };
    await fake(page, times, { graph: timesGraph });
    await serve(page, times, now);
  };

  /** make: the picture at each size; its word goes to the end of the names of the pictures. */
  const sizes = async (page, make) => {
    if (phone) return make("");
    for (const [width, height, word] of [
      [1440, 900, ""],
      [1024, 768, "-1024"],
    ]) {
      await page.setViewportSize({ width, height });
      await make(word);
    }
  };
  /** The record as one comes to it for the first time: the panel is folded. */
  const fresh = async (page, ref) => {
    if (page.url().startsWith(base)) await page.evaluate(() => localStorage.removeItem("amemo.record.panel"));
    await show(page, ref);
  };
  const address = (ref, version) => `/ui/atom/${encodeURIComponent(ref)}?view=versions&at=${version}`;
  const settled = (page) => page.waitForTimeout(500);
  const beside = (page) => page.locator(".beside");
  const name = (page, of) => beside(page).getByRole("tab", { name: t(`page.panel.${of}`), exact: true });
  const chosen = (page, version = "") =>
    page.locator(`.vs [data-version${version && `="${version}"`}][aria-current="true"]`);
  const marks = (page) => page.locator(".rec__col :is(ins, del)");
  const deed = (page) => page.locator(".vline__deeds .smallbtn").first();
  /** V: my text of today with what it changed. */
  const history = async (page) => {
    await page.locator('[data-opens="versions"]').waitFor();
    await page.keyboard.press("v");
    await marks(page).first().waitFor();
    await settled(page);
  };
  const same = (scene, what, a, b) => {
    const off = ["x", "y", "width", "height"].filter((k) => Math.abs((a?.[k] ?? 0) - (b?.[k] ?? 0)) > 0.5);
    if (!a || !b || off.length)
      throw new Error(`${scene}: ${what}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
  };
  /** No name of «Окрестность» lies over another one or goes out of the panel. */
  const apart = async (page, scene) => {
    const bad = await page.locator(".around__name").evaluateAll((all) => {
      const panel = all[0]?.closest(".beside")?.getBoundingClientRect();
      const boxes = all.map((el) => el.getBoundingClientRect());
      const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      return boxes.flatMap((a, i) => {
        const out = !panel || a.left < panel.left || a.right > panel.right;
        return out || boxes.some((b, j) => j !== i && meet(a, b)) ? (all[i].textContent ?? "") : [];
      });
    });
    if (bad.length) throw new Error(`${scene}: names over each other or out of the panel: ${bad.join(", ")}`);
  };
  /** The first change is in the window, under the bar of the page. */
  const inSight = async (page, scene) => {
    const first = await marks(page).first().boundingBox();
    const { height } = page.viewportSize();
    if (!first || first.y < 90 || first.y + first.height > height)
      throw new Error(`${scene}: the first change is not in sight: ${JSON.stringify(first)}`);
  };

  return {
    // 192. the three names of the panel: what each has, how it goes along to another record with a clean text, and its
    // button on the same pixels open and folded. On a phone the page of the source stands over the record
    async "192-panel-names"(page) {
      await serveWay(page);
      await serveEvac(page);
      await sizes(page, async (word) => {
        await fresh(page, evac);
        if (phone) {
          await page.locator(".rec__sources .golink").first().click();
          await beside(page).locator(".textLayer").first().waitFor();
          await settled(page);
          await shot(page, "192-panel-source");
          await beside(page).locator(".beside__head .iconbtn").first().click();
          await beside(page).waitFor({ state: "detached" });
          return;
        }
        await history(page);
        await page.locator(".rec__meta").getByRole("link", { name: WAY, exact: true }).click();
        await page.locator("#rec-title", { hasText: WAY }).waitFor();
        await page.locator(".vs [data-version]").first().waitFor();
        await settled(page);
        if (await chosen(page).count()) throw new Error("192: a version is chosen on the next record");
        await shot(page, `192-panel-next${word}`);
        await name(page, "around").click();
        await page.locator(".around a").nth(7).waitFor();
        await settled(page);
        await apart(page, `192-panel-around-many${word}`);
        await shot(page, `192-panel-around-many${word}`);
        await page.goBack();
        await page.locator("#rec-title", { hasText: EVAC }).waitFor();
        await page.locator(".around a").nth(2).waitFor();
        await settled(page);
        await apart(page, `192-panel-around${word}`);
        await shot(page, `192-panel-around${word}`);
        await name(page, "source").click();
        await beside(page).locator(".textLayer").first().waitFor();
        await settled(page);
        await shot(page, `192-panel-source${word}`);
        const button = beside(page).locator(".beside__head .iconbtn[aria-expanded]");
        const stood = await box(button);
        await button.click();
        await beside(page).waitFor({ state: "detached" });
        const corner = page.locator(".leaf__panel");
        await corner.hover();
        await page.waitForTimeout(900);
        same(`192-panel-folded${word}`, "the button of the panel moved", stood, await box(corner));
        await shot(page, `192-panel-folded${word}`, { button: stood });
        await corner.click();
        await beside(page).locator(".textLayer").first().waitFor();
      });
    },

    // 193. the versions of a record in three places: my text of today with its own change, four steps down by the
    // arrows, another base by choice, the panel in a narrow page, the text of the crystal and the proposal by the words
    // that name them, an address of no version, and the rows beside the text one writes. On a phone the rows stand in
    // the card over the title
    async "193-versions-places"(page) {
      const { now } = await serveEvac(page);
      await sizes(page, async (word) => {
        now.state = "apart_same";
        await fresh(page, evac);
        const title = await box(page.locator("#rec-title"));
        await history(page);
        await shot(page, `193-versions${word}`);
        if (phone) {
          await versionRows(page);
          await settled(page);
          await shot(page, "193-versions-card");
        }
        await chosen(page).focus();
        for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown");
        await chosen(page, id(0x11)).waitFor();
        await deed(page).waitFor();
        await settled(page);
        const old = await box(page.locator("#rec-title"));
        // the title keeps its height: no line of it breaks anew over a version
        same(`193-versions-step${word}`, "the title", { height: title.height }, { height: old.height });
        await shot(page, `193-versions-step${word}`, { marks: await marks(page).count() });
        if (!phone) {
          const row = page.locator(".vs__item").filter({ has: page.locator(`[data-version="${id(4)}"]`) });
          await row.hover();
          await row.locator(".vs__menu").click();
          await page.getByRole("menuitem", { name: t("versions.act.compare_with"), exact: true }).click();
          await row.getByRole("img", { name: t("versions.compared") }).waitFor();
          await page.mouse.move(2, 2);
          await settled(page);
          await shot(page, `193-versions-compared${word}`);
        }
        if (word) {
          // the left column brought back: the page is narrow, and the panel stays beside its text
          await page.keyboard.press("v");
          await chosen(page, id(5)).waitFor();
          await page.locator(".bar__fold").click();
          await page.locator('.rec[data-room="narrow"] > .beside').waitFor();
          await settled(page);
          await shot(page, "193-versions-side");
        }
        await fresh(page, evac);
        await page
          .locator(".rec__meta")
          .getByRole("button", { name: t("page.other_text"), exact: true })
          .click();
        await deed(page).waitFor();
        await settled(page);
        await shot(page, `193-versions-other${word}`, { deeds: await box(deed(page)) });
        now.state = "suggested_other";
        await fresh(page, evac);
        await page.locator(".meta__need .golink").click();
        await deed(page).waitFor();
        await settled(page);
        await shot(page, `193-versions-asks${word}`, {
          said: await page.locator(".vline__deeds").textContent(),
        });
        await open(page, address(evac, made(99)), 600);
        await page.locator(".rec__blank").getByText(t("versions.not_here")).waitFor();
        await shot(page, `193-versions-none${word}`);
        if (phone) return;
        // a proposal stands in the place of «9 версий»
        now.state = "apart_same";
        await fresh(page, evac);
        await history(page);
        await write(page);
        if (await chosen(page).count()) throw new Error("193: a version is chosen over the text in writing");
        await shot(page, `193-versions-edit${word}`, { done: await box(page.locator(".rec__done")) });
      });
    },

    // 194. forty versions of three places: the rows with their line, one run opened, a version from the middle with its
    // change in sight; a press on a row does not move the list. On a phone the card opens with the chosen row in sight
    // and stays while the text goes
    async "194-versions-forty"(page) {
      await serveTimes(page);
      const middle = FORTY_NODES.filter((x) => x.line === "lab")[3].id;
      await sizes(page, async (word) => {
        const list = page.locator(phone ? ".vcard__in" : ".beside__in");
        const rowInSight = async (scene) => {
          const [row, place] = [await chosen(page).boundingBox(), await list.boundingBox()];
          if (!row || !place || row.y < place.y || row.y + row.height > place.y + place.height)
            throw new Error(`${scene}: the chosen row is not in sight`);
        };
        await fresh(page, times);
        await history(page);
        await inSight(page, `194-versions-forty${word}`);
        if (phone) await versionRows(page);
        await settled(page);
        await rowInSight(`194-versions-forty${word}`);
        await shot(page, `194-versions-forty${word}`, { rows: await page.locator(".vs > li").count() });
        const runs = page.locator(".vs__fold[data-row]");
        const closed = await runs.count();
        await runs.first().click();
        await settled(page);
        if ((await runs.count()) !== closed - 1) throw new Error("194: «Ещё N» opened more than its own run");
        await shot(page, `194-versions-run${word}`, { runs: closed });
        await open(page, address(times, middle), 600);
        await marks(page).first().waitFor();
        await settled(page);
        await inSight(page, `194-versions-middle${word}`);
        if (phone) await versionRows(page);
        await settled(page);
        await rowInSight(`194-versions-middle${word}`);
        await shot(page, `194-versions-middle${word}`);
        const from = await list.evaluate((el) => el.scrollTop);
        const rows = page.locator(".vs [data-version]");
        const now = await rows.evaluateAll((all) =>
          all.findIndex((el) => el.getAttribute("aria-current") === "true"),
        );
        await rows.nth(now + 1).click();
        await settled(page);
        if (!phone) {
          const to = await list.evaluate((el) => el.scrollTop);
          if (from !== to) throw new Error(`194: a press on a row moved the list: ${from} → ${to}`);
          return;
        }
        const card = page.locator(".vcard__head");
        await page.evaluate(() => window.scrollTo(0, 0));
        await settled(page);
        await page.evaluate(() => window.scrollTo(0, 500));
        await settled(page);
        const stays = await box(card);
        if (!stays || stays.y < 0 || stays.y > 120) throw new Error("194: the card went away with the text");
        await shot(page, "194-versions-scrolled", { card: stays });
      });
    },

    // 195. a text the service refused waits, and the text of the crystal is taken: nothing typed is lost, and the line
    // says so
    async "195-versions-taken-held"(page) {
      const { now, st } = await serveEvac(page);
      await page.route(
        (url) => decodeURIComponent(url.pathname) === `/api/v1/records/${evac}/versions/take`,
        (route) => {
          now.payload = evacPayload(EVAC_TEXTS.lab[2]);
          const written = { revision: 6, revision_id: id(6), recorded_at: at(0) };
          now.over = { ...written, version_count: 10, versions: undefined };
          st.graph = evacGraph(true);
          const answer = { ref: evac, revision: 6, revision_id: id(6), changeset_id: made(61) };
          return json(route, { ...answer, answer: null, status: "auto_verified" });
        },
      );
      await page.route(
        (url) => url.pathname === "/api/v1/submit",
        (route) => json(route, { title: "too_long", status: 422, code: "too_long" }, 422),
      );
      await show(page, evac);
      await write(page);
      await page.locator(".cm--edit .cm-content").press("ControlOrMeta+End");
      await page.keyboard.type(" Детям нужен шлем.");
      await page.keyboard.press("ControlOrMeta+e");
      await page.locator(".undo").getByText(t("session.saved"), { exact: true }).waitFor();
      // the time to undo has passed, and the service did not take the text
      const said = page.locator(".sessline");
      await said.waitFor();
      await open(page, address(evac, id(0x13)), 600);
      await deed(page).click();
      await said.getByText(t("session.replaced"), { exact: true }).waitFor();
      await settled(page);
      await shot(page, "195-versions-taken-held", { said: await said.textContent() });
    },
  };
};
