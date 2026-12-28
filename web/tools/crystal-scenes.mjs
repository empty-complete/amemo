// Scenes of crystals, people and keys for tools/ui-review.mjs: the states a person meets rarely and the main scenes
// pass by. A crystal that is not here, the refusals of an invitation, requests for access, computers and keys, a
// document without a place, the page of the bundles. Every answer is faked by the contract: nothing is signed, sent
// or removed. The ids are hand-made ones (…-0000-7000-8000-…): tools/time_requests.py knows their addresses by that.
import { asPage } from "./as-page.mjs";

const WIRE = "0193b7c2-0000-7000-8000-00000000c101";
const WIRE_2 = "0193b7c2-0000-7000-8000-00000000c102";
const NEIGHBOUR = "0193b7c2-0000-7000-8000-00000000c201";
const PERSON = "0193b7c2-0000-7000-8000-00000000a003";
const BORIS = "0193b7c2-0000-7000-8000-00000000a002";
/** Two ids of one person, 43 characters each. */
const OLD_ID = "K7QFxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA";
const NEW_ID = "9TRAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA";
const SEEN = "2026-12-21T10:00:00Z";
const LINK = "aW52aXRhdGlvbi1mb3ItdWktcmV2aWV3LTAxMjM0NTY3";
const PASSWORD = "липа-Кедр-47-ольха";
const digest = (c) => `sha256:${c.repeat(64)}`;

/** localStorage of a scene: «Выйти» stands only in a browser that came by a token. */
export const storage = { "server-leave": { "amemo.token": "amt_review-token-of-a-browser" } };

export default ({
  base,
  t,
  open,
  openPlace,
  openStorage,
  shot,
  json,
  problemJson,
  find,
  fakeTeam,
  remoteOf,
  teamId,
  names,
  me,
}) => {
  const crystal = { id: teamId(0), name: names[0] };
  const under = `/api/v1/crystals/${crystal.id}`;
  const path = (route) => new URL(route.request().url()).pathname;
  const get = (route) => route.request().method() === "GET";
  /** The answer of the service with some fields of the scene. */
  const patched = async (route, over) => json(route, { ...(await (await asPage(route)).json()), ...over });

  /** The list of crystals of the sample with one cloud crystal; `over` — more of its connection. */
  const cloud = (page, over) =>
    page.route(
      (u) => u.pathname === "/api/v1/crystals",
      async (route) => {
        if (!get(route)) return route.fallback();
        const { crystals } = await (await route.fetch()).json();
        const remote = { ...remoteOf({ state: "in_sync", role: "admin" }), ...over };
        const row = { ...crystal, main: false, atoms: 12, created_at: SEEN, remote };
        return json(route, { crystals: [...crystals, row] });
      },
    );

  /** The page «О кристалле» of a crystal kept in brief, with one neighbour. */
  const about = (page) =>
    page.route(
      (u) => u.pathname === `${under}/about`,
      (route) =>
        json(route, {
          brief: true,
          crystal,
          about: "Наблюдения за ветром и осадками на площадке у реки.",
          topics: [
            { name: "ветер", tag: "ветер", n: 38 },
            { name: "осадки", tag: "осадки", n: 21 },
            { name: "Поверка", folder: "Поверка", n: 7 },
          ],
          records: 410,
          owner: { uid: BORIS, name: "Борис Ким" },
          neighbours: [
            {
              id: "0193b7c2-0000-7000-8000-00000000c301",
              crystal: NEIGHBOUR,
              url: "https://river.example.org",
              link: `https://river.example.org/about#${LINK}`,
              name: "Гидропост",
              topics: ["уровень воды", "лёд"],
              records: 120,
            },
          ],
          hash: "0123456789abcdef",
          role: "member",
          url: "https://team.example.org",
          kept: true,
          fetched_at: SEEN,
        }),
    );

  /** «Профиль» with the key and the computers of the scene; `deeds` answers the addresses of the key by their last
   * word, and the one-time window is given to each. */
  const identity = (page, over, deeds = {}) =>
    page.route(
      (u) => /^\/api\/v1\/identity(\/|$)/.test(u.pathname),
      (route) => {
        const what = path(route).split("/").at(-1);
        if (what === "identity") return get(route) ? patched(route, over) : route.fallback();
        if (what === "window" && !deeds.window) return json(route, { window: "review" });
        return deeds[what] ? deeds[what](route) : route.fallback();
      },
    );
  const code = (c) => Array.from({ length: 5 }, () => c.repeat(4)).join("-");
  const computer = (c, label, state, more = {}) => ({
    key: `${c.repeat(42)}A`,
    shown: code(c),
    label,
    this: state === "this",
    since: "2026-12-03T10:00:00Z",
    state,
    waiting: [],
    ...more,
  });
  const LOCKED = {
    id: NEW_ID,
    shown: "K7QF-2M9T-XW4H-8RPA-CD3N",
    key: { state: "locked", saved: "2026-12-20T10:00:00Z", made: "2026-12-19T10:00:00Z" },
    was: [],
    waiting: [],
    asks: [],
    card_step: "passed",
  };

  /** The window «Опубликовать» of a record of the sample, with the preview of the scene. */
  const publishing = async (page, preview) => {
    const ref = await find("Погрешность влажности В-2");
    await fakeTeam(page, { states: [{ state: "in_sync" }] });
    await page.route(
      (u) => /\/api\/v1\/crystals\/[^/]+\/publish\/preview$/.test(u.pathname),
      (route) => preview(route, route.request().postDataJSON().refs),
    );
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.getByRole("button", { name: t("page.more"), exact: true }).click();
    await page.getByRole("menuitem", { name: t("page.send") }).click();
    await page.getByRole("menuitem", { name: "Метеостанция", exact: true }).click();
    return page.getByRole("dialog", { name: t("team.publish.title") });
  };
  const leaving = (record, label, over = {}) => ({
    record,
    revision: null,
    body: { kind: "parameter", label: { ru: label } },
    removed: [],
    refused: [],
    new_tags: [],
    files: [],
    links: [],
    mentions: [],
    mentions_total: 0,
    references: [],
    digest: `sha256:${record}`,
    ...over,
  });

  return {
    // a record of a crystal that is not here: from the server, kept without a connection, and what its own version
    // leaves out
    async "far-record"(page) {
      let state = "fresh";
      await page.route(
        (u) => u.pathname.startsWith(`${under}/far/records/${WIRE}`),
        (route) => {
          if (!get(route)) {
            const refusal = { type: "about:blank", title: "left out", status: 409, code: "left_out" };
            return json(route, { ...refusal, links: 3, sources: 2 }, 409);
          }
          return json(route, {
            crystal,
            wire: WIRE,
            page: {
              payload: {
                kind: "note",
                label: { ru: "Порывы у реки сильнее, чем на крыше" },
                summary_plain: { ru: "Порывы у реки сильнее, чем на крыше" },
                body: { ru: "За ноябрь порывы у реки выше на 3–4 м/с. На крыше датчик закрывает парапет." },
                tags: ["ветер"],
              },
              sources: [
                {
                  object: "obj:0193b7c2-0000-7000-8000-00000000c401",
                  object_name: "Журнал наблюдений, ноябрь.pdf",
                  object_version: 1,
                  digest: digest("a"),
                  selectors: [{ type: "page", value: 12, label: "10" }],
                  quote: "Порыв 19 м/с, 14:20, площадка у реки.",
                  verdict: "ok",
                },
              ],
              attachments: [
                {
                  object: "obj:0193b7c2-0000-7000-8000-00000000c402",
                  object_version: 1,
                  digest: digest("b"),
                  label: "схема-площадки.png",
                },
              ],
            },
            state,
            kept: true,
            opened_at: SEEN,
            own: null,
          });
        },
      );
      await open(page, `/ui/far/${crystal.id}/${WIRE}`);
      const own = page.locator(".far").getByRole("button", { name: t("far.own"), exact: true });
      await own.waitFor();
      await shot(page, "far-record");
      await own.click();
      await page.locator(".far__leftout").waitFor();
      await page.locator(".far__leftout").scrollIntoViewIfNeeded();
      await shot(page, "far-record-left-out");
      state = "no_connection";
      await open(page, `/ui/far/${crystal.id}/${WIRE}`);
      await page.locator(".far__strip").waitFor();
      await shot(page, "far-record-kept");
    },
    // the page of a crystal in brief: a topic opened, the pages read before, a neighbour and «Попросить»
    async "far-topic"(page) {
      await about(page);
      await page.route(
        (u) => u.pathname === "/api/v1/asks",
        (route) => (get(route) ? json(route, { asks: [] }) : route.abort()),
      );
      await page.route(
        (u) => u.pathname === `${under}/far/recent`,
        (route) => json(route, { items: [{ wire: WIRE, label: "Порывы у реки сильнее, чем на крыше" }] }),
      );
      await page.route(
        (u) => u.pathname === `${under}/far/records`,
        (route) =>
          json(route, {
            items: [
              { wire: WIRE, label: "Порывы у реки сильнее, чем на крыше", recorded_at: SEEN },
              { wire: WIRE_2, label: "Анемометр А-1: сверка с эталоном", recorded_at: SEEN },
            ],
            next_cursor: "2",
            total: 38,
            state: "fresh",
          }),
      );
      await open(page, `/ui/crystal/${crystal.id}`);
      await page
        .locator(".about__topics")
        .getByRole("button", { name: /^ветер/ })
        .click();
      await page
        .locator(".about__topics")
        .getByRole("button", { name: t("far.more") })
        .waitFor();
      await shot(page, "far-topic");
      const neighbours = page.locator(".about__neighbours");
      await neighbours.getByRole("button", { name: t("team.ask.do"), exact: true }).click();
      await neighbours.getByLabel(t("team.ask.note")).waitFor();
      await neighbours.scrollIntoViewIfNeeded();
      await shot(page, "far-neighbour-ask");
    },
    // «Искать в чужих кристаллах» under the own results: before the press, then a crystal that answered and one without
    // a link
    async "far-search"(page) {
      const other = { id: teamId(1), name: names[1] };
      await page.route(
        (u) => u.pathname === "/api/v1/search/far",
        (route) =>
          json(
            route,
            get(route)
              ? {
                  crystals: [
                    { ...crystal, topics: ["влажности"] },
                    { ...other, topics: [] },
                  ],
                }
              : {
                  q: "влажности",
                  groups: [
                    {
                      crystal,
                      state: "fresh",
                      items: [
                        { wire: WIRE, label: "Датчик влажности В-2 зимой", snippet: "при инее завышает" },
                        { wire: WIRE_2, label: "Поверка датчиков влажности", snippet: null },
                      ],
                    },
                    { crystal: other, state: "no_connection", items: [] },
                  ],
                },
          ),
      );
      await open(page, `/ui/search?q=${encodeURIComponent("влажности")}`);
      const far = page.locator(".far__search");
      await far.waitFor();
      await far.scrollIntoViewIfNeeded();
      await shot(page, "far-search");
      await far
        .getByRole("button", { name: t("far.search"), exact: true })
        .first()
        .click();
      await far.getByRole("region", { name: other.name }).waitFor();
      await far.scrollIntoViewIfNeeded();
      await shot(page, "far-search-found");
    },
    // «Выйти» on the page of a server: the question, then a server that does not answer
    async "server-leave"(page) {
      await page.route(
        (u) => u.pathname === "/api/v1/session",
        (route) =>
          patched(route, {
            owner: false,
            local: false,
            role: "member",
            person: { uid: me, name: "Анна Смирнова" },
          }),
      );
      await page.route(
        (u) => u.pathname === "/api/v1/team/tokens",
        (route) => route.fulfill(problemJson(503, "unavailable")),
      );
      // the sample service knows no token: the browser keeps it, the requests go without it
      await page.route(
        (u) => u.pathname.startsWith("/api/v1/"),
        (route) => {
          const { authorization: _, ...headers } = route.request().headers();
          return route.fallback({ headers });
        },
      );
      await openPlace(page, "profile");
      await page
        .locator(".setwin .settings__ctl")
        .getByRole("button", { name: t("signin.leave") })
        .click();
      const dialog = page.getByRole("dialog", { name: t("signin.leave"), exact: true });
      await dialog.waitFor();
      await shot(page, "server-leave");
      await dialog.getByRole("button", { name: t("signin.leave"), exact: true }).click();
      await dialog.getByRole("alert").waitFor();
      await shot(page, "server-leave-offline");
    },
    // the sign-in after a token the service did not take
    async "signin-refused"(page) {
      await page.route("**/api/v1/**", (route) => route.fulfill(problemJson(401, "unauthorized")));
      await page.goto(`${base}/ui/`);
      await page.getByLabel(t("signin.token")).fill("amt_token-of-another-service");
      await page.getByRole("button", { name: t("signin.enter"), exact: true }).click();
      await page.getByText(t("signin.rejected")).waitFor();
      await shot(page, "signin-refused");
    },
    // an invitation: a link without its code, a new computer of a member, an invitation of another person, too many
    async "join-ways"(page) {
      const answers = {
        device: {
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            crystal,
            role: "member",
            device: true,
            member: { name: "Анна Смирнова" },
            expires_at: "2099-12-31T00:00:00Z",
            format: "amem.sync/1",
          }),
        },
        "not-yours": problemJson(409, "identity_mismatch"),
        "too-many": { ...problemJson(429, "too_many"), headers: { "Retry-After": "30" } },
      };
      let answer = answers.device;
      await page.route("**/api/v1/join/preview", (route) => route.fulfill(answer));
      // the code of a link stays in the tab: the page without one is opened first
      await page.goto(`${base}/join`);
      await page.getByText(t("join.no_code")).waitFor();
      await shot(page, "join-no-code");
      for (const [name, one] of Object.entries(answers)) {
        answer = one;
        await page.goto("about:blank");
        await page.goto(`${base}/join#${LINK}`);
        if (name === "device") {
          await page.getByRole("button", { name: t("join.here") }).click();
          await page.getByText(t("join.you", { name: "Анна Смирнова" })).waitFor();
        } else await page.getByRole("alert").waitFor();
        await shot(page, `join-${name}`);
      }
    },
    // «Попросить здесь» on the page of a link: the form, the request that waits, the answer in the same browser
    async "about-ask-here"(page) {
      await page.route("**/api/v1/about/look", (route) =>
        json(route, {
          crystal,
          about: "Наблюдения за ветром и осадками на площадке у реки.",
          topics: ["ветер", "осадки"],
          records: 410,
          moved: null,
          features: ["ask"],
          key_sets: [],
        }),
      );
      await page.route("**/api/v1/asks", (route) => json(route, { state: "waiting" }, 201));
      await page.route("**/api/v1/asks/look", (route) => json(route, { state: "yes" }));
      await page.goto(`${base}/about#${LINK}`);
      const box = page.locator("form.about__form");
      await page.getByRole("button", { name: t("team.ask.here") }).click();
      await box.getByLabel(t("team.ask.name")).fill("Глеб Орлов");
      await box.getByLabel(t("team.ask.note")).fill("Веду журнал замеров на соседней площадке.");
      await shot(page, "about-ask-form");
      await box.getByRole("button", { name: t("team.ask.do"), exact: true }).click();
      await page.getByText(t("team.ask.waiting", { crystal: crystal.name })).waitFor();
      await shot(page, "about-ask-waiting");
      await page.goto("about:blank");
      await page.goto(`${base}/about#${LINK}`);
      await page.getByText(t("team.ask.accepted", { crystal: crystal.name })).waitFor();
      await shot(page, "about-ask-accepted");
    },
    // the crystals of the settings: a connection that was not finished and the own requests in each of their states
    async "crystals-unfinished-and-asks"(page) {
      await page.route(
        (u) => u.pathname === "/api/v1/crystals",
        (route) =>
          get(route)
            ? patched(route, {
                unfinished: [
                  {
                    name: "meteo",
                    url: "https://team.example.org",
                    crystal_name: crystal.name,
                    error: "the server did not answer in 30 s",
                  },
                ],
              })
            : route.fallback(),
      );
      const ask = (n, name, state) => ({
        id: `0193b7c2-0000-7000-8000-00000000f1${n}0`,
        url: "https://river.example.org",
        crystal: null,
        name,
        link: null,
        state,
        role: state === "yes" ? "reader" : null,
        created_at: SEEN,
        checked_at: SEEN,
      });
      await page.route(
        (u) => u.pathname === "/api/v1/asks",
        (route) =>
          json(route, {
            asks: [
              ask(1, "Гидропост", "waiting"),
              ask(2, "Ледомер", "yes"),
              ask(3, "Склад", "no"),
              ask(4, "Экспедиция", "closed"),
            ],
          }),
      );
      await openStorage(page);
      const row = page.locator("[data-unfinished]");
      await row.waitFor();
      await row.scrollIntoViewIfNeeded();
      await shot(page, "crystals-unfinished");
      const mine = page.getByRole("region", { name: t("team.ask.do"), exact: true });
      await mine.getByText(t("team.ask.closed", { crystal: "Экспедиция" })).waitFor();
      await mine.scrollIntoViewIfNeeded();
      await shot(page, "crystals-asks");
    },
    // «Команда» of an administrator: requests of a stranger, of an author and of a removed member, then new ids
    async "team-asks-and-ids"(page) {
      await fakeTeam(page, { states: [{ state: "in_sync", role: "admin" }] });
      const ask = (n, name, more) => ({
        id: `0193b7c2-0000-7000-8000-00000000f2${n}0`,
        name,
        note: null,
        created_at: SEEN,
        link: null,
        no_address: false,
        ...more,
      });
      await page.route(
        (u) => u.pathname === `${under}/team/asks`,
        (route) =>
          json(route, {
            asks: [
              ask(1, "Глеб Орлов", { link: "для сайта", note: "Веду журнал замеров на соседней площадке." }),
              ask(2, "Вера Петрова", {
                uid: PERSON,
                known: "author",
                records: 14,
                person_id: code("V"),
                accepted_id: code("A"),
                invited_at: SEEN,
                role: "member",
              }),
              ask(3, "Боря", {
                uid: BORIS,
                known: "author",
                records: 6,
                proven: true,
                known_name: "Борис Ким",
              }),
              ask(4, "Дина Сафина", { uid: PERSON, known: "removed", proven: true, removed_at: SEEN }),
            ],
          }),
      );
      await page.route(
        (u) => u.pathname === `${under}/team/ids`,
        (route) =>
          json(route, {
            waiting: [
              {
                uid: PERSON,
                name: "Вера Петрова",
                id: NEW_ID,
                shown: code("V"),
                computer: "телефон",
                since: SEEN,
                first: true,
                days: 3,
                stolen: false,
              },
              {
                uid: BORIS,
                name: "Борис Ким",
                id: OLD_ID,
                shown: code("K"),
                computer: "ноутбук",
                since: SEEN,
                first: false,
                days: null,
                stolen: true,
              },
            ],
            same: [],
          }),
      );
      await openStorage(page);
      await page.locator(`[data-to="storage/c-${teamId(0)}"]`).click();
      await page.getByRole("button", { name: t("storage.members") }).click();
      const asks = page.getByRole("region", { name: t("team.asks.title", { count: 4 }), exact: true });
      await asks.waitFor();
      await asks.scrollIntoViewIfNeeded();
      await shot(page, "team-asks");
      await asks.getByRole("button", { name: t("team.asks.readmit"), exact: true }).click();
      const sure = page.getByRole("alertdialog");
      await sure.waitFor();
      await shot(page, "team-asks-readmit");
      await sure.getByRole("button", { name: t("team.cancel"), exact: true }).click();
      await sure.waitFor({ state: "detached" });
      const ids = page.getByRole("region", { name: t("team.ids.title"), exact: true });
      await ids.scrollIntoViewIfNeeded();
      await shot(page, "team-ids");
      await ids.getByRole("button", { name: t("team.ids.decline"), exact: true }).click();
      await sure.waitFor();
      await shot(page, "team-ids-decline");
    },
    // the status bar of an administrator: a new member (what «Новое» asks has no point here)
    async "status-new-member"(page) {
      await cloud(page, { team: { pass_on: true, joined: 7, name: "Вера", asks: 0 } });
      await open(page, "/ui/");
      await page.locator(".sbar__trouble").click();
      const label = t("statusbar.point.new_member", { name: "Вера" });
      await page.locator(".small").getByRole("heading", { name: label, exact: true }).waitFor();
      await shot(page, "status-new-member");
    },
    // publishing a record the crystal has already, then one that takes a card of a document along
    async "publish-there"(page) {
      const there = [{ ref: "atm:0193b7c2-0000-7000-8000-0000000000c2", label: "Погрешность влажности В-2" }];
      const dialog = await publishing(page, (route) =>
        json(route, { type: "about:blank", title: "there", status: 409, code: "version_there", there }, 409),
      );
      await dialog.getByRole("button", { name: t("team.publish.send_version"), exact: true }).waitFor();
      await shot(page, "publish-there");
    },
    async "publish-documents"(page) {
      const card = "atm:0193b7c2-0000-7000-8000-0000000000c1";
      const label = "СП 20.13330.2016. Нагрузки и воздействия";
      const dialog = await publishing(page, (route, refs) =>
        json(route, {
          name: "team",
          records: refs.map((r) => ({ ref: r, label: r, kind: "parameter", person: false })),
          missing: [],
          chain: [],
          server_cards: true,
          documents: [{ ref: card, label, stays: ["note", "keyword", "accessed"], chain: false }],
          already_there: [{ ref: "atm:0193b7c2-0000-7000-8000-0000000000c3", label: "Руководство МС-1" }],
          outgoing: [
            ...refs.map((r) => leaving(r, "Погрешность влажности В-2: ±2 %")),
            leaving(card, label, {
              document: true,
              files: [
                {
                  object: "obj:0193b7c2-0000-7000-8000-00000000c403",
                  name: "СП 20.13330.2016.pdf",
                  kind: "file",
                  media_type: "application/pdf",
                  url: null,
                  retrieved_at: null,
                },
              ],
            }),
          ],
          digest: digest("d"),
          digest_with_links: digest("e"),
        }),
      );
      await dialog.getByRole("button", { name: `${t("team.publish.do")}…` }).click();
      await dialog.getByTestId("publish-documents").waitFor();
      await dialog.getByTestId("publish-documents").scrollIntoViewIfNeeded();
      await shot(page, "publish-documents");
    },
    // the computers of a person, «Отозвать» with its result and the new key after it
    async "keys-computers"(page) {
      const closing = (i, state) => ({ crystal: teamId(i), name: names[i], state });
      await identity(
        page,
        {
          ...LOCKED,
          computers: [
            computer("A", "Рабочий", "this"),
            computer("B", "Ноутбук", "other"),
            computer("C", "Планшет", "ask"),
            computer("D", "Старый", "revoked", { revoked: "2026-12-20T10:00:00Z" }),
            computer("E", "Дача", "closed", { waiting: ["Склад"] }),
          ],
        },
        {
          revoke: (route) =>
            json(route, {
              crystals: [closing(0, "closed"), closing(1, "waiting"), closing(2, "unknown")],
              signed: true,
              after: "simple_password",
            }),
        },
      );
      await openPlace(page, "profile");
      const list = page.getByRole("list", { name: t("identity.computers"), exact: true });
      await list.waitFor();
      await list.scrollIntoViewIfNeeded();
      await shot(page, "keys-computers");
      await list
        .locator("li", { hasText: "Ноутбук" })
        .getByRole("button", { name: t("identity.revoke") })
        .click();
      const dialog = page.getByRole("dialog", { name: t("identity.revoke_title", { name: "Ноутбук" }) });
      await dialog.locator('input[type="password"]').fill(PASSWORD);
      await shot(page, "keys-revoke");
      await dialog.getByRole("button", { name: t("identity.revoke"), exact: true }).click();
      await dialog.getByText(t("identity.simple_password")).waitFor();
      await shot(page, "keys-revoke-done");
      await dialog.getByRole("button", { name: t("identity.new_key"), exact: true }).click();
      const renew = page.getByRole("dialog", { name: t("identity.new_key"), exact: true });
      await renew.getByText(t("identity.stolen")).waitFor();
      await shot(page, "keys-new-key");
    },
    // «Добавить компьютер»: the password of a saved key, then the link and a crystal without a connection
    async "keys-add-computer"(page) {
      await cloud(page, {});
      await identity(
        page,
        { ...LOCKED, computers: [computer("A", "Рабочий", "this")] },
        {
          link: (route) =>
            json(route, {
              link: "amemo-add:eyJ2IjoxLCJjcnlzdGFscyI6WyJyZXZpZXciXX0",
              expires_at: "2099-12-31T00:00:00Z",
              crystals: [
                { crystal: teamId(0), name: names[0], state: "ready" },
                { crystal: teamId(1), name: names[1], state: "unreachable" },
              ],
            }),
        },
      );
      await openPlace(page, "profile");
      await page
        .locator(".setwin")
        .getByRole("button", { name: t("identity.add"), exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: t("identity.add_title"), exact: true });
      await dialog.locator('input[type="password"]').fill(PASSWORD);
      await shot(page, "keys-add-password");
      await dialog.getByRole("button", { name: t("identity.next"), exact: true }).click();
      await dialog.getByRole("button", { name: t("identity.copy"), exact: true }).waitFor();
      await shot(page, "keys-add-link");
    },
    // a plain browser: the key asks for the code that `amemo identity` prints
    async "keys-door-code"(page) {
      const key = { state: "none", saved: null, made: null };
      const own = { id: null, draft: {}, card: null, crystals: [], name_changed: false };
      await page.route(
        (u) => u.pathname === "/api/v1/people/me",
        (route) => json(route, get(route) ? own : route.request().postDataJSON()),
      );
      await identity(
        page,
        { ...LOCKED, id: null, shown: null, key, computers: [] },
        { window: (route) => route.fulfill(problemJson(403, "door")) },
      );
      await openPlace(page, "profile");
      const row = page.locator(".setwin .settings__row", { hasText: t("identity.no_card") });
      await row.getByRole("button", { name: t("identity.make"), exact: true }).click();
      const card = page.getByRole("dialog", { name: "Pass Card", exact: true });
      await card.getByRole("button", { name: t("people.card.sign"), exact: true }).click();
      const dialog = page.getByRole("dialog", { name: t("identity.code"), exact: true });
      await dialog.getByLabel(t("identity.code"), { exact: true }).fill("4821-7703");
      await shot(page, "keys-door-code");
    },
    // a person who says who they were before: the line on the page and the window «Проверить»
    async "people-claim"(page) {
      const met = [{ crystal: crystal.name, host: null }];
      const row = { who: PERSON, name: "Анна Петрова", num: 2, label: null, met, removed: false, also: [] };
      await page.route(
        (u) => u.pathname === "/api/v1/people",
        (route) => (get(route) ? patched(route, { met: [row], met_count: 1 }) : route.fallback()),
      );
      await page.route(
        (u) => u.pathname === `/api/v1/people/${PERSON}`,
        (route) =>
          json(route, {
            ...row,
            me: false,
            ids: [{ id: NEW_ID, now: true, by: crystal.name, crystal_id: crystal.id }],
            like: null,
            same_id: null,
            signed: { n: 40, all: 52 },
            card: {
              name: "Анна Петрова",
              about: "Метеоролог, веду площадку у реки.",
              at: "2026-12-20",
              gone: false,
            },
            claims: 0,
            claim: {
              was: OLD_ID,
              id: NEW_ID,
              who: OLD_ID,
              name: "Анна Петрова",
              met,
              check: true,
              old: true,
              before: { name: "Анна Петрова", about: "anna.example.org", at: "2026-03-03" },
              denied: null,
              writes: null,
            },
          }),
      );
      await openPlace(page, "profile/people");
      await page.locator(".people .setitem__name button", { hasText: "Анна Петрова (2)" }).click();
      const check = page.locator(".people__claim").getByRole("button", { name: t("people.claim.check") });
      await check.waitFor();
      await shot(page, "people-claim");
      await check.click();
      await page.getByRole("dialog", { name: t("people.claim.check"), exact: true }).waitFor();
      await shot(page, "people-claim-check");
    },
    // files that wait for a place: the folder and what was found there; a row without a place that records cite
    async "documents-no-place"(page) {
      const row = {
        id: "0193b7c2-0000-7000-8000-00000000f301",
        card: null,
        object: "0193b7c2-0000-7000-8000-00000000f302",
        version: 1,
        label: "Протокол испытаний мачты.pdf",
        name: "Протокол испытаний мачты.pdf",
        type: null,
        author: null,
        year: null,
        status: null,
        state: "no_place",
        kind: "file",
        size: 20_971_520,
        pages: 12,
        records: 14,
        proposals: 0,
        digest: digest("c"),
        cloud: false,
        zotero: null,
      };
      await page.route(
        (u) => u.pathname === "/api/v1/documents",
        (route) => (get(route) ? json(route, { items: [row], cursor: null, no_card: 0 }) : route.fallback()),
      );
      await page.route(
        (u) => u.pathname === "/api/v1/documents/held",
        (route) => json(route, { count: 3, size: 41_943_040 }),
      );
      await page.route(
        (u) => u.pathname === "/api/v1/documents/find",
        (route) => json(route, { bound: 2, cut: true }),
      );
      await page.route(
        (u) => u.pathname.startsWith("/api/v1/documents/held/"),
        (route) => {
          const refusal = { type: "about:blank", title: "records", status: 409, code: "records" };
          return json(route, { ...refusal, count: 14 }, 409);
        },
      );
      await open(page, "/ui/documents");
      const held = page.locator(".docs-held");
      await held.getByRole("button", { name: t("docs.held.do.pick"), exact: true }).click();
      await held.getByLabel(t("docs.path")).fill("/home/anna/Документы");
      await shot(page, "documents-folder");
      await held.locator("form").getByRole("button").click();
      await held.getByRole("status").waitFor();
      await shot(page, "documents-found");
      const remove = page
        .locator(".docs-row")
        .getByRole("button", { name: t("docs.held.do.remove"), exact: true });
      await remove.click();
      await remove.last().click();
      await page.locator(".docs-row").getByRole("alert").waitFor();
      await shot(page, "documents-no-place");
    },
    // «Убрать» for a chosen document: the question, then the refusal of a cited one
    async "documents-remove"(page) {
      await page.route(
        (u) => u.pathname === "/api/v1/documents/remove",
        (route) => {
          const refusal = { type: "about:blank", title: "cited", status: 409, code: "document_cited" };
          return json(route, { ...refusal, records: 14 }, 409);
        },
      );
      await open(page, "/ui/documents");
      const choice = page.locator(".docs-row").getByRole("checkbox").first();
      await choice.locator("xpath=ancestor::label[1]").click();
      await page
        .locator(".docs-select")
        .getByRole("button", { name: t("docs.do.remove"), exact: true })
        .click();
      const dialog = page.getByRole("alertdialog");
      await dialog.waitFor();
      await shot(page, "documents-remove");
      await dialog.getByRole("button", { name: t("docs.do.remove"), exact: true }).click();
      await dialog.getByText(t("docs.records", { count: 14 })).waitFor();
      await shot(page, "documents-remove-cited");
    },
    // the bundles as a page of their own: what to take, the bundle that is ready, the import
    async "bundles-page"(page) {
      const id = "0193b7c2-0000-7000-8000-00000000f401";
      await page.route(
        (u) => u.pathname === "/api/v1/bundles/export",
        (route) =>
          json(route, {
            id,
            summary: { counts: { atoms: 24, links: 31, objects: 3 }, warnings: [], missing_files: 1 },
            download: `/api/v1/bundles/${id}/download`,
            report: null,
          }),
      );
      await open(page, "/ui/bundles");
      await page.locator(".bform").waitFor();
      await shot(page, "bundles-page-export");
      await page
        .locator(".bform")
        .getByRole("button", { name: t("bundles.build"), exact: true })
        .click();
      await page.locator(".bdone").waitFor();
      await shot(page, "bundles-page-done");
      await open(page, "/ui/bundles?tab=import");
      await page.locator(".bimport").waitFor();
      await shot(page, "bundles-page-import");
    },
  };
};
