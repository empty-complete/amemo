// Scenes of tools/ui-review.mjs for the windows and cards of records that had no picture: moving and renaming
// a folder, filing a record with its «Отменить», why two records are linked, splitting and grouping, the
// kinds, a record begun from a field, what Catalyst proposes, two records marked as different, the new address of a
// crystal, «Подборки», a starting text. Nothing here changes the base: what a press would write is answered by the
// scene. The ids are hand-made (…-0000-7000-8000-…): tools/time_requests.py takes no 404 for them as a fault.
// The numbers begin at 140: the ones after 118 are for the other scenes of ui-review.mjs.
import { program } from "./frame-scenes.mjs";

const made = (n) => `0193b7c2-0000-7000-8000-0000000f28${String(n).padStart(2, "0")}`;
const AT = "2026-12-20T09:30:00Z";
const LATER = "2026-12-20T09:36:00Z";

/** Three thoughts in one text: scene 143 splits it. */
const TEXT = [
  "Датчик В-2 обмерзает при влажности выше 90 %.",
  "Тогда он показывает 99–100 %.",
  "Психрометр в те же часы даёт около 88 %.",
].join(" ");

export default ({ t, open, openMenu, shot, box, find, json, phone, team }) => {
  const recordPage = async (page, ref) => {
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.locator("#rec-title").waitFor();
  };
  /** A row of the menu that is open now. */
  const row = (page, name) => page.getByRole("menuitem", { name, exact: true });
  /** «⋯» of a record → its row. */
  const fromMenu = async (page, name) => {
    await page.getByRole("button", { name: t("page.more"), exact: true }).click();
    await row(page, name).click();
  };
  /** «Сведения» of a record, in the place beside it. */
  const details = async (page) => {
    await fromMenu(page, t("page.details"));
    return page.getByRole("complementary", { name: t("page.details") });
  };
  /** The links of a record that has few: the line of one relation. */
  const line = (page, rel) => page.locator(".facts__row--links").filter({ hasText: t(`page.${rel}`) });
  /** «⋯» of such a line, or of one of its rows. */
  const menuOf = (at) =>
    at
      .getByRole("button", { name: t("page.menu"), exact: true })
      .first()
      .click();
  /** The address of a record: the page asks /records/atm%3A<id>, the colon comes encoded. */
  const at = (url, ref, tail = "") => decodeURIComponent(url.pathname) === `/api/v1/records/${ref}${tail}`;
  /** The answer of the service to a GET, changed by `edit`. */
  const change = (page, match, edit) =>
    page.route(match, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      return route.fulfill({ response, json: edit(await response.json()) });
    });

  /** The record is made of two others: «Состоит из» stands on its page, and its «⋯» splits and groups. */
  const ofParts = (page, ref, parts) =>
    page.route(
      (u) => at(u, ref, "/links"),
      (route) =>
        json(
          route,
          parts.map(([other, label, kind], i) => ({
            id: made(20 + i),
            rel: "part_of",
            direction: "in",
            other: { ref: other, label, kind },
            agent: "person:owner",
            created_at: AT,
            review_class: "manual",
          })),
        ),
    );

  return {
    // 140. A folder of the library, a name already taken, a free place, and the name in its row.
    async "140-folder-move"(page) {
      const twin = { path: "Проекты/Области", name: "Области", count: 0, children: [] };
      await change(
        page,
        (u) => u.pathname === "/api/v1/folders",
        (tree) => ({
          ...tree,
          folders: tree.folders.map((f) =>
            f.path === "Проекты" ? { ...f, children: [...f.children, twin] } : f,
          ),
        }),
      );
      await open(page, "/ui/records");
      if (phone) await openMenu(page);
      const row = page.locator('#sidebar a[data-folder-path="Области"]').first();
      const closed = page.locator("#sidebar .ftoggle[aria-expanded=false]");
      await page.locator("#sidebar .ftoggle").first().waitFor();
      for (let i = 0; i < 80 && !(await row.isVisible()) && (await closed.count()); i++) {
        await closed.first().click();
        await page.waitForTimeout(120);
      }
      const entry = (name) => page.getByRole("menuitem", { name, exact: true });
      const menu = page.locator(".fmenu");
      await row.press("Shift+F10");
      await entry(t("tree.move")).waitFor();
      await shot(page, "140-folder-menu", { menu: await box(menu) });
      await entry(t("tree.move")).click();
      const dialog = page.locator(".move-window");
      const tree = page.getByRole("treegrid", { name: t("folders.to") });
      const reason = t("folders.has_name", { name: "Области" });
      await tree.getByRole("row", { name: `Проекты, ${reason}` }).waitFor();
      await shot(page, "140-folder-move-taken", { dialog: await box(dialog) });
      await tree.getByRole("row", { name: "Архив", exact: true }).click();
      await shot(page, "140-folder-move", { dialog: await box(dialog) });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await row.press("Shift+F10");
      await entry(t("folders.rename")).click();
      const field = page.getByRole("textbox", { name: t("folders.rename"), exact: true });
      await field.waitFor();
      await shot(page, "140-folder-rename", { field: await box(field) });
    },

    // 141. another folder in «Сведения» of a record, then the usual line with «Отменить»
    async "141-record-folder"(page) {
      const ref = await find("Проверить крепление мачты");
      await page.route(
        (u) => at(u, ref, "/folder"),
        (route) => json(route, { ref, folder: null }),
      );
      await recordPage(page, ref);
      const folder = (await details(page)).locator(".details__row").filter({ hasText: t("page.folder") });
      await folder.getByRole("button").click();
      const dialog = page.locator(".move-window");
      const top = dialog.getByRole("row").first();
      await top.waitFor();
      await shot(page, "141-record-folder", { dialog: await box(dialog) });
      await top.click();
      await dialog.getByRole("button", { name: t("tree.move"), exact: true }).click();
      const toast = page.locator(".undo").filter({ hasText: t("write.undo") });
      await toast.waitFor();
      await shot(page, "141-undo-toast", { toast: await box(toast) });
    },

    async "141-record-folder-many"(page) {
      // Enough places to search, including several names beginning with the same word.
      const folders = ["Площадка", "Склад", "Станция", "Мастерская", "Лаборатория"].map((name) => ({
        path: name,
        name,
        count: 0,
        children: ["Осмотры", "Планы"].map((leaf) => ({
          path: `${name}/${leaf}`,
          name: leaf,
          count: 0,
          children: [],
        })),
      }));
      await change(
        page,
        (u) => u.pathname === "/api/v1/folders",
        (tree) => ({ ...tree, folders: [...tree.folders, ...folders] }),
      );
      await recordPage(page, await find("Проверить крепление мачты"));
      const folder = (await details(page)).locator(".details__row").filter({ hasText: t("page.folder") });
      await folder.getByRole("button").click();
      const dialog = page.locator(".move-window");
      await dialog.getByRole("searchbox", { name: t("folders.find") }).fill("осм");
      await dialog.getByRole("row", { name: "Осмотры", exact: true }).first().waitFor();
      await shot(page, "141-record-folder-many", { dialog: await box(dialog) });
    },

    async "141-record-folder-several"(page) {
      await open(page, `/ui/records?folder=${encodeURIComponent("Проекты/Метеоплощадка")}`);
      await page.locator(".record-list__choose").click();
      const boxes = page.locator(".record-list .rowgrid__chk");
      for (const i of [0, 1, 2]) await boxes.nth(i).check();
      const bar = page.getByRole("toolbar", { name: t("select.bar") });
      const move = bar.getByRole("button", { name: t("select.move") });
      if (await move.isVisible()) await move.click();
      else {
        await bar.getByRole("button", { name: t("record.more") }).click();
        await row(page, t("select.move")).click();
      }
      const dialog = page.locator(".move-window");
      await dialog.getByRole("row").first().click();
      await shot(page, "141-record-folder-several", { dialog: await box(dialog) });
    },

    // 142. «⋯» of a link; why the two are linked: who proposed it, who checked it; the links taken away, in «Сведения»
    async "142-link-why"(page) {
      const ref = await find("Иней на корпусе");
      const other = await find("Диапазон влажности В-2");
      const away = await find("Нужен ли обогрев В-2");
      const quotes = [
        "При инее В-2 показывает 99–100 %, а психрометр — около 88 %.",
        "В-2 измеряет относительную влажность во всём диапазоне.",
      ];
      await change(
        page,
        (u) => at(u, ref, "/links"),
        (links) => links.map((l) => (l.rel === "contradicts" ? { ...l, review_class: "accepted" } : l)),
      );
      await page.route(
        (u) => u.pathname === "/api/v1/link-proposals",
        (route) =>
          json(route, {
            items: [
              {
                proposal_id: made(1),
                rel: "contradicts",
                src: { ref, revision: 1, quote: quotes[0], start: 0, end: quotes[0].length },
                dst: { ref: other, revision: 1, quote: quotes[1], start: 0, end: quotes[1].length },
                reason: "Производитель обещает весь диапазон, а при инее шкала у верхнего края врёт.",
                rules_version: "linking/1",
                origin: "linker",
                parent_id: null,
                state: "published",
                pending_reason: null,
                link_id: null,
                proposer_model: "claude-opus-5-5",
                proposer_model_source: "observed",
                created_at: AT,
                decided_at: LATER,
                reviews: [
                  {
                    verdict: "accept",
                    reason: "Оба текста об одной шкале и расходятся.",
                    outcome: "applied",
                    void_reason: null,
                    reviewer_model: "claude-sonnet-5-5",
                    reviewer_model_source: "observed",
                    counter_id: null,
                    link_id: null,
                    created_at: LATER,
                    finalized_at: LATER,
                  },
                ],
              },
            ],
            total: 1,
          }),
      );
      await page.route(
        (u) => u.pathname === "/api/v1/link-vetoes",
        (route) =>
          json(route, {
            items: [
              {
                veto_id: made(2),
                rel: "see_also",
                src: ref,
                dst: away,
                owner: "person:owner",
                reason: "вопрос уже закрыт",
                created_at: AT,
                lifted_at: null,
                lifted_by: null,
              },
            ],
            total: 1,
          }),
      );
      await recordPage(page, ref);
      const link = line(page, "rel.contradicts").locator("dd");
      await menuOf(link);
      await row(page, t("page.unlink")).waitFor();
      await shot(page, "142-link-menu", { menu: await box(page.locator(".stepmenu")) });
      await row(page, t("page.why")).click();
      const story = page.locator(".lev").first();
      await story.locator(".lev__quote").nth(1).waitFor();
      await shot(page, "142-link-why", { story: await box(story) });
      await page.keyboard.press("Escape");
      await story.waitFor({ state: "detached" });
      const gone = (await details(page)).getByRole("list", { name: t("page.links_gone") });
      await gone.getByRole("link", { name: "Нужен ли обогрев В-2 зимой?" }).waitFor();
      await gone.scrollIntoViewIfNeeded();
      await shot(page, "142-links-gone", { gone: await box(gone) });
    },

    // 143. «Разделить на части…»: the parts, their check, what came out
    async "143-split"(page) {
      const ref = await find("Иней на корпусе");
      await ofParts(page, ref, [
        [await find("Нужен ли обогрев В-2 зимой?"), "Нужен ли обогрев В-2 зимой?", "question"],
        [await find("Ставим мачту на 2 м"), "Ставим мачту на 2 м", "decision"],
      ]);
      const cut = (one) => Array.from(TEXT).slice(one.start, one.end).join("");
      await page.route(
        (u) => at(u, ref, "/derived"),
        (route) =>
          json(route, {
            ref,
            revision: 1,
            text: TEXT,
            can_edit: true,
            as_parent: [],
            as_child: null,
            molecules: [],
            labels: {},
          }),
      );
      await page.route(
        (u) => at(u, ref, "/split/preview"),
        (route) => {
          const { parts } = route.request().postDataJSON();
          return json(route, {
            parent: ref,
            revision: 1,
            parts: parts.map((one) => ({ text: cut(one), ...one, quote: cut(one), kind: "fact" })),
            warnings: [],
          });
        },
      );
      await page.route(
        (u) => at(u, ref, "/split"),
        (route) => {
          const { parts } = route.request().postDataJSON();
          const children = parts.map((one, i) => ({
            ref: `atm:${made(10 + i)}`,
            position: i,
            quote: cut(one),
            start: one.start,
            end: one.end,
            revision: 1,
            status: "verified",
            current_revision: 1,
          }));
          return json(route, {
            op_id: made(3),
            parent: ref,
            revision: 1,
            state: "applied",
            agent: "person:owner",
            changeset_id: made(4),
            undo_changeset_id: null,
            created_at: AT,
            undone_at: null,
            stale: false,
            replayed: false,
            children,
            labels: Object.fromEntries(
              children.map((c, i) => [c.ref, { ref: c.ref, label: parts[i].text ?? c.quote, kind: "fact" }]),
            ),
          });
        },
      );
      await recordPage(page, ref);
      await menuOf(line(page, "rel_in.part_of").locator("dt"));
      await row(page, t("page.split")).click();
      const dialog = page.getByRole("dialog", { name: t("derived.split_title") });
      const second = dialog.locator(".derived__edit textarea").nth(1);
      await second.waitFor();
      await shot(page, "143-split", { dialog: await box(dialog) });
      await second.fill("При обмерзании В-2 показывает 99–100 %.");
      await dialog.getByRole("button", { name: t("derived.check"), exact: true }).click();
      const preview = dialog.locator(".derived__preview");
      await preview.waitFor();
      await preview.scrollIntoViewIfNeeded();
      await shot(page, "143-split-check", { preview: await box(preview) });
      await dialog.getByRole("button", { name: t("derived.apply"), exact: true }).click();
      await dialog.getByText(t("derived.split_keeps")).waitFor();
      await shot(page, "143-split-done", { dialog: await box(dialog) });
    },

    // 144. «Собрать группу…» out of the parts of a record, and the card of a group there is
    async "144-group"(page) {
      const ref = await find("Иней на корпусе");
      const names = ["Нужен ли обогрев В-2 зимой?", "Ставим мачту на 2 м"];
      const [heating, mast] = [await find(names[0]), await find(names[1])];
      const members = [
        { ref, label: "Иней на корпусе завышает показания В-2", kind: "fact" },
        { ref: heating, label: names[0], kind: "question" },
      ].map((one) => ({ ...one, status: "verified", revision: 1 }));
      const group = { id: made(5), name: "В-2 зимой", version: 1, members };
      await ofParts(page, ref, [
        [heating, names[0], "question"],
        [mast, names[1], "decision"],
      ]);
      await page.route(
        (u) => at(u, ref, "/derived"),
        (route) =>
          json(route, {
            ref,
            revision: 1,
            text: TEXT,
            can_edit: true,
            as_parent: [],
            as_child: null,
            molecules: [group],
            labels: {},
          }),
      );
      await page.route(
        (u) => u.pathname === `/api/v1/molecules/${group.id}`,
        (route) =>
          json(route, {
            ...group,
            rationale: "Иней и вопрос об обогреве — об одном датчике.",
            state: "active",
            agent: "person:owner",
            created_at: AT,
            links: [{ link_id: made(20), rel: "answers", src: heating, dst: ref }],
            provenance: [],
            history: [
              {
                version: 1,
                action: "create",
                detail: {},
                agent: "person:owner",
                changeset_id: made(6),
                at: AT,
              },
            ],
            can_edit: true,
          }),
      );
      await recordPage(page, ref);
      const parts = line(page, "rel_in.part_of").locator("dt");
      await menuOf(parts);
      await row(page, t("page.group")).click();
      const making = page.getByRole("dialog", { name: t("derived.group_title") });
      await making.getByRole("textbox", { name: t("derived.name"), exact: true }).fill("Датчики зимой");
      await making.getByRole("textbox", { name: t("derived.rationale") }).fill("Всё о морозе и инее.");
      await making.locator(".uicheck").first().click();
      await shot(page, "144-group", { dialog: await box(making) });
      await making.getByRole("button", { name: t("edit.cancel"), exact: true }).click();
      await making.waitFor({ state: "detached" });
      await menuOf(parts);
      await row(page, group.name).click();
      const card = page.getByRole("dialog", { name: group.name });
      await card.locator(".derived__parts li").first().waitFor();
      await shot(page, "144-group-card", { dialog: await box(card) });
    },

    // 145. «Виды записей»: the list, a kind of one's own, a line taken out of it, a kind that has records and so is not
    // deleted, and a kind out of the box; nothing is saved
    async "145-kinds"(page) {
      const line = (code, name) => ({
        key: code,
        path: `qualifiers[property=${code}]`,
        type: "text",
        label: { ru: name },
      });
      const own = {
        code: "osmotr_ploshchadki",
        pack: "mine",
        label: { ru: "Осмотр площадки" },
        target: "atom",
        applies_to: "osmotr_ploshchadki",
        family: "work",
        form: [line("chto_osmotreli", "Что осмотрели"), line("kto_byl", "Кто был")],
        body: "wanted",
        widgets: ["sources", "links", "around"],
        start: { ru: "Погода:\n\nЧто заметили:\n\nЧто сделать:" },
        editable: true,
        records: 12,
        away: 0,
        stamp: "sample",
      };
      await change(
        page,
        (u) => u.pathname === "/api/v1/templates",
        (kinds) => [...kinds, own],
      );
      await page.route(
        (u) => u.pathname === `/api/v1/packs/mine/templates/${own.code}`,
        (route) => json(route, own),
      );
      const place = page.locator(".setwin .setview__page");
      const rows = place.locator(".setlist li");
      await open(page, "/ui/?settings=kinds");
      await rows.first().waitFor();
      await shot(page, "145-kinds", { rows: await rows.count() });
      await open(page, `/ui/?settings=atoms/kinds/${own.code}`);
      const text = place.getByRole("textbox", { name: t("kindpage.text"), exact: true });
      await text.waitFor();
      await shot(page, "145-kind-own", { text: await box(text) });
      await place
        .getByRole("button", { name: t("kindpage.remove", { name: "Кто был" }), exact: true })
        .click();
      await place.getByRole("button", { name: t("record.more"), exact: true }).click();
      await shot(page, "145-kind-removed");
      await row(page, t("kindpage.delete")).click();
      const held = place.getByRole("alert");
      await held.waitFor();
      await shot(page, "145-kind-in-use", { held: await box(held) });
      await open(page, "/ui/?settings=atoms/kinds/decision");
      await text.waitFor();
      await shot(page, "145-kind-shipped", { text: await box(text) });
    },

    // 146. the kind of a new record: one list by name under its chip
    async "146-kind-picker"(page) {
      await open(page, "/ui/new?kind=note");
      await page.locator(".editor__kind .kindbtn").click();
      const list = page.locator(".kindpop");
      await list.locator(".kindopt").first().waitFor();
      await shot(page, "146-kind-picker", { list: await box(list) });
      if (!(await list.evaluate((el) => el.checkVisibility({ opacityProperty: true }))))
        throw new Error("the list of kinds is not to be seen");
    },

    // 147. a record that is not there yet: the last row in the list of a field, its own text on the next tab of the
    // program, and the field that waits for it
    async "147-new-object"(page) {
      const name = "Полевой психрометр";
      await page.route(
        (u) => u.pathname === "/api/v1/submit",
        (route) => route.abort(),
      );
      await program(page);
      await open(page, "/ui/new?kind=note");
      await page.getByRole("textbox", { name: t("edit.title"), exact: true }).fill("Сверили показания В-2");
      await page.getByPlaceholder(t("edit.add_record")).first().fill(name);
      const last = page.getByRole("option", { name: t("asked.new", { name }), exact: true });
      await last.waitFor();
      await shot(page, "147-new-object", { list: await box(page.locator(".palette__list")) });
      await last.click();
      await page.waitForFunction((n) => document.querySelector(".title--edit")?.value === n, name);
      await page.waitForTimeout(400);
      await shot(page, "147-new-object-beside");
      if (phone) {
        await page.locator(".bar__one").click();
        await page.getByRole("menuitemradio").first().click();
      } else await page.getByRole("tab").first().click();
      const waits = page.locator(".pill--waits");
      await waits.waitFor();
      await shot(page, "147-new-object-waits", { chip: await box(waits) });
    },

    // 148. a better title Catalyst offers: the last words of the grey line, and the variants they open
    async "148-title-proposal"(page) {
      const ref = await find("Проверить крепление мачты");
      await page.route(
        (u) => u.pathname === "/api/v1/enrichment/proposals",
        (route) =>
          json(route, {
            items: [
              {
                id: made(7),
                op: "clarify",
                state: "pending",
                inputs: [],
                body: {
                  field: "label",
                  lang: "ru",
                  before: "Проверить крепление мачты после ветра",
                  variants: ["Осмотреть растяжки мачты после ветра", "Мачта держится на растяжках"],
                  reason: "В тексте названы растяжки и основание.",
                },
                created_at: AT,
                reviews: [],
              },
            ],
          }),
      );
      await recordPage(page, ref);
      const words = page.getByRole("button", { name: t("page.title_offer"), exact: true });
      await words.waitFor();
      await shot(page, "148-title-proposal", { words: await box(words) });
      await words.click();
      await row(page, t("page.title_keep")).waitFor();
      await shot(page, "148-title-variants", { menu: await box(page.locator(".stepmenu")) });
    },

    // 149. a group Catalyst proposes in the talk; the talk is made here
    async "149-grouping"(page) {
      const label = ["Иней на корпусе завышает показания В-2", "Нужен ли обогрев В-2 зимой?"];
      const refs = [await find(label[0]), await find(label[1])];
      const snippets = [
        "При инее В-2 показывает 99–100 %, а психрометр — около 88 %.",
        "Иней на корпусе даёт 99–100 %. Обогрев или другой датчик?",
      ];
      const slot = (name) => ({
        slot: name,
        client: "claude-code",
        model: "claude-opus-5-5",
        effort: "high",
        connected: true,
        available: true,
        source: "settings",
        reason: null,
      });
      const thread = { id: made(8), title: "Собери записи про зиму", created_at: AT, updated_at: LATER };
      const turn = {
        id: made(9),
        thread: thread.id,
        task: "organize",
        created_at: AT,
        question: "Собери записи про зиму",
        answer: "Две записи об одном датчике зимой.",
        sources: refs.map((ref, i) => ({ ref, revision: 1, label: label[i], snippet: snippets[i] })),
        followups: [],
        grouping: {
          id: made(30),
          name: "В-2 зимой",
          rationale: "Иней и вопрос об обогреве — об одном датчике.",
          members: refs.map((ref) => ({ ref, revision: 1 })),
          molecule_id: null,
        },
      };
      for (const [path, body] of [
        [
          "chat/agents",
          {
            activity: { state: "idle", reason: null },
            enabled: false,
            paused: false,
            independent_review: false,
            agents: [slot("linker"), slot("reviewer")],
          },
        ],
        ["chat/threads/linker", { threads: [thread] }],
        ["chat/conversations/linker", { thread, turns: [turn] }],
      ])
        await page.route(
          (u) => u.pathname === `/api/v1/${path}`,
          (route) => json(route, body),
        );
      // the talk of Catalyst about its own tasks is empty here: the service does not know this chat
      await page.route(
        (u) => u.pathname.startsWith("/api/v1/catalyst/dialogue/threads/"),
        (route) => json(route, { items: [] }),
      );
      await open(page, "/ui/");
      if (phone) await openMenu(page);
      await page.locator(".sidebar__keeper").click();
      const card = page.locator("#agent-chat-panel .chat-group");
      await card.getByRole("button", { name: t("chat.group.create"), exact: true }).waitFor();
      await card.scrollIntoViewIfNeeded();
      await shot(page, "149-grouping", { card: await box(card) });
    },

    // 150. two records somebody said are different: under «Похожие», with the way to take the word back
    async "150-distinct"(page) {
      const ref = await find("Проверить крепление мачты");
      const other = await find("Ставим мачту на 2 м");
      const mark = {
        id: made(31),
        other: { ref: other, label: "Ставим мачту на 2 м" },
        reason: "одно — осмотр, другое — решение",
        agent: "person:owner",
        by_person: true,
      };
      await change(
        page,
        (u) => at(u, ref),
        (view) => ({ ...view, distinct: [mark] }),
      );
      await recordPage(page, ref);
      await fromMenu(page, t("page.similar"));
      const marks = page.getByRole("list", { name: t("page.not_same") });
      await marks.waitFor();
      await shot(page, "150-distinct", { marks: await box(marks) });
    },

    // 151. a crystal moved: its owner signs the new address on «О кристалле» and gets the statement
    async "151-crystal-new-address"(page) {
      const id = "H3YBM9knk9qkKm9egAPZB5VOVkOIUKTp4TvakOiGW7w";
      const about = `/api/v1/crystals/${team.crystal.id}/about`;
      await team.fake(page, { states: [{ state: "in_sync", role: "admin" }] });
      await change(
        page,
        (u) => u.pathname === "/api/v1/identity",
        (me) => ({ ...me, id, key: { ...me.key, state: "open" } }),
      );
      await page.route(
        (u) => u.pathname === "/api/v1/identity/window",
        (route) => json(route, { window: "window-of-the-scene" }),
      );
      await page.route(
        (u) => u.pathname === about || u.pathname.startsWith(`${about}/`),
        (route) => {
          const { pathname } = new URL(route.request().url());
          if (pathname === `${about}/links`) return json(route, []);
          if (pathname === `${about}/moved`)
            return json(route, {
              statement: "bW92ZWQ6aHR0cHM6Ly9uZXcuZXhhbXBsZS5vcmc.c2lnbmVkLWJ5LXRoZS1vd25lcg",
              put: true,
            });
          return json(route, {
            crystal: team.crystal,
            about: "Наблюдения за ветром и осадками на площадке у реки.",
            chosen: [],
            topics: [],
            records: 410,
            neighbours: [],
            hash: "0123456789abcdef",
            role: "admin",
            url: team.url,
            owner: { uid: team.me, name: "Анна Смирнова", id },
            owner_id: id,
            kept: true,
            fetched_at: "2026-12-21T10:00:00Z",
          });
        },
      );
      await open(page, `/ui/crystal/${team.crystal.id}`);
      await page.getByRole("button", { name: t("about.new_address"), exact: true }).click();
      const form = page.locator(".moved");
      await form.getByLabel(t("about.address"), { exact: true }).fill("https://new.example.org");
      await form.scrollIntoViewIfNeeded();
      await shot(page, "151-crystal-new-address", { form: await box(form) });
      await form.getByRole("button", { name: t("about.sign"), exact: true }).click();
      const statement = form.getByRole("textbox", { name: t("about.statement"), exact: true });
      await statement.waitFor();
      await statement.scrollIntoViewIfNeeded();
      await shot(page, "151-crystal-statement", { form: await box(form) });
    },

    // 152. «Подборки» as a page of its own, both tabs
    async "152-bundles"(page) {
      await open(page, "/ui/bundles");
      await page.locator("#bundles-title").waitFor();
      await shot(page, "152-bundles");
      await page.getByRole("tab", { name: t("bundles.tab_import") }).click();
      await page.locator(".bimport").waitFor();
      await shot(page, "152-bundles-import");
    },

    // 153. a new record whose kind begins with a text of its own
    async "153-starting-text"(page) {
      const start = { ru: "## Что решили\n\n## Почему так\n\n## От чего отказались" };
      await change(
        page,
        (u) => u.pathname === "/api/v1/templates",
        (kinds) => kinds.map((kind) => (kind.code === "decision" ? { ...kind, start } : kind)),
      );
      await open(page, "/ui/new?kind=decision");
      const text = page.locator(".cm--edit .cm-content").filter({ hasText: "От чего отказались" });
      await text.waitFor();
      await shot(page, "153-starting-text", { text: await box(text) });
    },
  };
};
