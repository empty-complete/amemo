// Scenes of tools/ui-review.mjs for «Приложения» (src/features/connections): the page, its windows and the step of the
// first launch in every state a person can meet. The computer of CI has no programs, so the scene is the service: it
// answers /connections and /cloud-access by the contract and changes nothing in the base. Tailscale, Claude and
// ChatGPT are never opened. The ids are hand-made ones (…-0000-7000-8000-…): tools/time_requests.py knows their
// addresses by that. The pictures are called as the states of the drawing.
import { atWidths } from "./news-scenes.mjs";

const HOST = "https://amemo.example.ts.net";
const OWN_HOST = "https://amemo.example.org";
const HERE = "http://127.0.0.1:8767";
const made = (n) => `0193b7c2-0000-7000-8000-0000000a99${String(n).padStart(2, "0")}`;
const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
const soon = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();

/* ---------- the places, as amemo/agents/families.py gives them; fam is their family ---------- */
const PLACE = {
  program: null,
  kind: "local",
  state: "not_connected",
  where: null,
  outside: false,
  does: "settings",
  action: "connect",
  menu: [],
  reason: null,
  detail: null,
  last_seen: null,
  write: null,
  grants: [],
  conflict: null,
  step: null,
  note: null,
};
const CALLED = { state: "connected", action: null, menu: ["check", "crystals", "disconnect"] };
const on = (days) => ({ ...CALLED, last_seen: ago(days) });
const WAITS = { ...CALLED, state: "waiting" };
const BUSY = { state: "connecting", action: null };
const OFF = { state: "not_connected", action: "connect", menu: [], last_seen: null, grants: [] };
const refused = (reason) => ({ state: "failed", action: "retry", reason, detail: reason });

const program = (fam, id, name, more) => ({ ...PLACE, fam, id, program: id, name, ...more });
const inWsl = (id, where, more) => ({
  ...program(id === "codex" ? "chatgpt" : "claude", id, id === "codex" ? "Codex" : "Claude Code"),
  id: `${id}@wsl:${where}`,
  kind: "wsl",
  where,
  ...more,
});
/** A distribution nobody has looked into. */
const ASLEEP = {
  ...PLACE,
  fam: "wsl",
  id: "wsl:lab",
  kind: "wsl",
  name: "lab",
  where: "lab",
  state: "unchecked",
  does: "look",
  action: "look",
};
const given = (n, more) => ({ ...CALLED, menu: ["crystals", "disconnect"], grants: [made(n)], ...more });
const site = (fam, id, name, more) =>
  program(fam, id, name, { kind: "site", outside: true, does: "address", ...more });
const key = (n, name, outside, more) => ({
  ...PLACE,
  fam: "access",
  id: `key:${made(n)}`,
  kind: "key",
  name,
  outside,
  does: null,
  ...given(n),
  ...more,
});
/** A command for the terminal of a distribution the press did not reach. */
const byHand = (where, reason) => {
  const exe = "C:\\Program Files\\amemo\\amemo.exe";
  const run = `"$(wslpath '${exe}')" mcp --agent model:claude-code --place wsl:${where}`;
  const text = `claude mcp add --transport stdio --scope user amemo -- ${run}`;
  return { ...refused(reason), state: "step", action: "show", step: { kind: "command", text, file: null } };
};
/** Cursor whose file has notes of the person: amemo does not touch it. */
const PASTE = {
  ...refused("by_hand"),
  state: "step",
  action: "show",
  step: {
    kind: "paste",
    text: `"amemo": {\n  "url": "${HERE}/mcp",\n  "headers": {\n    "X-Amemo-Agent": "model:cursor"\n  }\n}`,
    file: "C:\\Users\\user\\.cursor\\mcp.json",
  },
};
/** An entry of amemo the person wrote. */
const FOREIGN = {
  ...refused("two_servers"),
  state: "choose",
  action: "choose",
  conflict: {
    theirs: '[mcp_servers.amemo]\ncommand = "C:\\\\Tools\\\\amemo.exe"\nargs = ["mcp"]',
    ours: '[mcp_servers.amemo]\ncommand = "amemo"\nargs = ["mcp", "--agent", "model:codex"]',
    hash: "sha256:shown",
  },
};

/** One computer: Claude Code and the site of Claude are connected, the others are not. */
const usual = () => [
  program("claude", "claude-code", "Claude Code", { does: "plugin", ...on(0) }),
  program("claude", "claude-desktop", "Claude Desktop"),
  site("claude", "claude-web", "Claude (claude.ai)", given(1, { last_seen: ago(1) })),
  program("chatgpt", "codex", "Codex"),
  site("chatgpt", "chatgpt", "ChatGPT"),
  program("others", "cursor", "Cursor"),
  key(2, "Zed", false, { last_seen: "2026-12-12T10:00:00Z" }),
];
/** The same with programs inside WSL. */
const withWsl = () => {
  const [code, desktop, web, codex, ...others] = usual();
  return [
    { ...code, where: "Windows" },
    inWsl("claude-code", "Debian", on(1)),
    inWsl("claude-code", "work"),
    desktop,
    web,
    { ...codex, where: "Windows" },
    inWsl("codex", "Debian"),
    ...others,
  ];
};
/** Some of the places say something else. */
const but = (places, more) => places.map((p) => (more[p.id] ? { ...p, ...more[p.id] } : p));
/** Nobody comes through the address yet. */
const NO_SITE = { "claude-web": OFF };

/** The access behind a place: by it an address stays open and «…» of a site is told apart. */
const HOSTS = { "claude-web": "claude.ai", chatgpt: "chatgpt.com" };
const grantOf = (p) => ({
  id: p.grants[0],
  kind: p.kind === "key" ? "key" : "sign_in",
  client_name: p.name,
  redirect_host: HOSTS[p.id] ?? null,
  known: true,
  name_unverified: false,
  agent: `model:cloud-${HOSTS[p.id] ?? "key"}-00dd`,
  write: true,
  crystals: [],
  key_tail: p.kind === "key" ? "7fQ2" : null,
  outside: p.outside,
  outdated: false,
  created_at: "2026-12-02T10:00:00Z",
  last_used_at: p.last_seen,
});

const address = (host) => ({
  enabled: true,
  state: "on",
  address: host,
  connector_url: `${host}/mcp`,
  action_url: null,
  detail: null,
  grants: 1,
  window_until: null,
  one_button: true,
  own_address: false,
  cloud_port: 8768,
});
const CLOSED = { enabled: false, state: "off", address: null, connector_url: null, action_url: null };
const SIGN_IN = { state: "needs_sign_in", action_url: "https://login.tailscale.com/a/example" };
const APPROVE = { state: "needs_approval", action_url: "https://login.tailscale.com/f/funnel" };
const CHECKING = { state: "starting", action_url: null, detail: "checking the address from the internet" };
const PORT = { ...CLOSED, state: "error", detail: "the cloud port 8768 is busy: free it and restart amemo" };
const FUNNEL = "this tailnet does not allow public addresses: its admin must turn on Funnel";
const LOST = "the public address stopped working: amemo is trying again";

/** Somebody who asks for access. */
const asks = (n, more) => ({
  id: made(n),
  redirect_host: "claude.ai",
  client_name: "Claude",
  known: true,
  name_unverified: false,
  client_host: null,
  created_at: ago(0),
  expires_at: soon(480),
  age_seconds: 20,
  approved: false,
  ...more,
});
const ODD = { redirect_host: "notes.example.net", client_name: "Notes", known: false, name_unverified: true };
const CODE = "K7M-2QX";

/** What the service gives with a new key; this one opens nothing. */
function newKey(url) {
  const secret = "amk_sample-key-that-opens-nothing";
  const Authorization = `Bearer ${secret}`;
  const amemo = { type: "http", url, headers: { Authorization } };
  const add = "claude mcp add --transport http --scope user amemo";
  const texts = {
    mcp_servers: JSON.stringify({ mcpServers: { amemo } }, null, 2),
    vscode: JSON.stringify({ servers: { amemo } }, null, 2),
    command: `${add} ${url} --header "Authorization: ${Authorization}"`,
  };
  return { key: secret, address: url, texts };
}

/** Something that waits until the scene lets it go on. */
function held() {
  let go;
  const wait = new Promise((resolve) => {
    go = resolve;
  });
  return { wait, go };
}

export default ({ base, t, open, openPlace, shot, box, json, problemJson, phone, rights }) => {
  /** The service of the scene. A press changes `s`, a scene changes it too, and the page reads it at its next question.
   * after — what a place becomes when it is pressed; start — what a start says; window — seconds amemo waits for a
   * site; wait — the presses are answered when it ends; down — how the list of places fails. */
  const service = async (page, over) => {
    const s = {
      places: usual(),
      cloud: address(HOST),
      asks: [],
      came: null,
      due: false,
      after: {},
      start: {},
      window: 600,
      check: true,
      wait: null,
      down: null,
      seen: { "claude-code": [5, 3], [`grant:${made(1)}`]: [5, 3], [`grant:${made(2)}`]: [5, 0] },
      ...over,
    };
    const find = (id) => s.places.find((p) => p.id === id);
    const list = () => {
      const families = ["claude", "chatgpt", "others", "access", "wsl"].flatMap((id) => {
        const places = s.places.filter((p) => p.fam === id).map(({ fam: _fam, ...p }) => p);
        const connected = places.filter((p) => p.state === "connected").length;
        return places.length ? [{ id, connected, total: places.length, places }] : [];
      });
      return {
        amemo_version: "0.1.0a20",
        plugin_api: 2,
        min_plugin_api: 2,
        wizard_due: s.due,
        autostart: true,
        checked_at: ago(0),
        programs: [],
        families,
        connect_all: [],
      };
    };
    const press = (p) => {
      Object.assign(p, { reason: null, detail: null, step: null, conflict: null }, s.after[p.id] ?? WAITS);
      return {
        program: p.id,
        ok: !p.reason,
        changed: !p.reason,
        left: p.step ? "command" : p.reason ? null : "restart",
        error: p.detail,
        notes: [],
        code: p.reason === "two_servers" ? "other_entry" : p.reason,
        command: p.step?.text ?? null,
      };
    };
    /** Every program of a family that is not connected, those of the sleeping distribution among them. */
    const pressAll = (family) => {
      const at = s.places.findIndex((p) => p.id === "claude-desktop");
      const asleep = s.places.some((p) => p.state === "unchecked");
      s.places = s.places.filter((p) => p.state !== "unchecked");
      if (asleep) s.places.splice(at, 0, inWsl("claude-code", "lab"));
      const loose = (p) => p.fam === family && p.kind !== "site" && p.state === "not_connected";
      return s.places.filter(loose).map(press);
    };
    const cloud = (route, more) => {
      s.cloud = { ...s.cloud, ...more };
      return json(route, s.cloud);
    };
    const answers = {
      "GET connections": async (route) => {
        if (s.down === "loading") await s.wait;
        if (s.down === "offline") return route.abort();
        if (s.down === "failed") return route.fulfill(problemJson(500, "internal_error"));
        return json(route, list());
      },
      "POST connections/connect": async (route, body) => {
        if (s.wait) await s.wait;
        const results = body.program === "all" ? pressAll(body.family) : [press(find(body.program))];
        return json(route, { results, ...list() });
      },
      "POST connections/disconnect": (route, { program: id }) => {
        Object.assign(find(id), OFF);
        const result = { program: id, ok: true, changed: true, left: null, error: null, notes: [] };
        return json(route, { results: [{ ...result, code: null, command: null }], ...list() });
      },
      "POST connections/wizard": (route) => {
        s.due = false;
        return json(route, { wizard_due: false });
      },
      "GET cloud-access": (route) => json(route, s.cloud),
      "POST cloud-access/start": (route) => cloud(route, { enabled: true, ...s.start }),
      "POST cloud-access/stop": (route) => cloud(route, CLOSED),
      "POST cloud-access/window": (route) => cloud(route, { window_until: soon(s.window) }),
      "PUT cloud-access/address": (route, body) =>
        cloud(route, { ...address(body.address), own_address: true, ...s.start }),
      "GET cloud-access/requests": (route) =>
        json(route, { requests: s.asks, rights: rights.page(rights.rows, "grant:new") }),
      "GET cloud-access/grants": (route) => {
        const all = s.places.filter((p) => p.grants.length && p.state !== "restored").map(grantOf);
        const grants = all.map((g) => (g.redirect_host && s.came ? { ...g, request_id: s.came } : g));
        return json(route, { grants, restored: [] });
      },
      "POST cloud-access/keys": async (route, body) => {
        if (s.wait) await s.wait;
        const p = key(30, body.name, !!body.outside, { state: "waiting" });
        s.places.push(p);
        const url = `${body.outside ? s.cloud.address : HERE}/mcp`;
        return json(route, { grant: grantOf(p), ...newKey(url) }, 201);
      },
      "POST cloud-access/keys/check": (route) =>
        json(route, { ok: s.check, reason: s.check ? "ok" : "service_down", detail: null }),
      "GET rights/agents": (route) => {
        const agents = Object.entries(s.seen).map(([who, [seen, writes]]) => {
          const kind = who.startsWith("grant:") ? "key" : "program";
          return { who, kind, name: who, since: null, seen, writes };
        });
        return json(route, { version: 0, total: 5, own: 3, agents });
      },
    };
    const decide = (route, id, { decision }) => {
      const yes = decision === "approve";
      const the = s.asks.filter((r) => r.id === id);
      // one answer lets one app in: the others are turned away, and nobody is waited for any more
      s.asks = yes ? the.map((r) => ({ ...r, approved: true })) : s.asks.filter((r) => r.id !== id);
      if (yes) s.cloud = { ...s.cloud, window_until: null };
      return json(route, yes ? { id, decision: "approved", confirm: CODE } : { id, decision: "denied" });
    };
    await page.route(
      (u) => /^\/api\/v1\/(connections|cloud-access|rights\/agents)(\/|$)/.test(u.pathname),
      (route) => {
        const path = new URL(route.request().url()).pathname.slice("/api/v1/".length);
        const method = route.request().method();
        const body = method === "GET" ? null : route.request().postDataJSON();
        const id = path.match(/^cloud-access\/requests\/(.+)$/)?.[1];
        if (id) return decide(route, id, body);
        const answer = answers[`${method} ${path}`];
        return answer ? answer(route, body) : route.fallback();
      },
    );
    // no page of another service opens, and what is copied stays here
    await page.addInitScript(() => {
      window.open = () => null;
      navigator.clipboard.writeText = async () => undefined;
    });
    return s;
  };

  /** The list has come: the head of a family or a row. */
  const listed = (page) => page.locator(".apps [aria-expanded], .apps [data-place]").first().waitFor();
  const appsPage = async (page, over) => {
    const s = await service(page, over);
    await openPlace(page, "apps");
    await listed(page);
    return s;
  };
  const button = (at, name) => at.getByRole("button", { name, exact: true });
  const row = (page, id) => page.locator(`[data-place="${id}"]`);
  const says = (page, id, words) => row(page, id).filter({ hasText: words }).waitFor();
  /** The button of a row: its word stands in many rows, so its name says whose it is. */
  const press = (page, word, of) => button(page, `${t(word)}, ${of}`).click();
  const menu = async (page, of, entry) => {
    await button(page, t("apps.more", { name: of })).click();
    if (entry) await page.getByRole("menuitem", { name: entry, exact: true }).click();
    else await page.getByRole("menu").waitFor();
  };
  const hint = async (at) => {
    await at.locator(".infotip__btn").last().click();
    await at.locator(".infotip[data-open]").waitFor();
  };
  /** A press on the title closes a hint and changes nothing. */
  const noHint = async (page) => {
    await page.locator(".setwin h2, .appwin h2").last().click();
    await page.locator(".infotip[data-open]").waitFor({ state: "detached" });
  };

  const win = (page) => page.locator(".appwin").last();
  const pic = async (page, name) => shot(page, name, { dialog: await box(win(page)) });
  const inWin = (page, words) => win(page).getByText(words).first().waitFor();
  const pressIn = (page, word) => button(win(page), t(word)).click();
  /** The button of the window stands there. */
  const offers = (page, word) => button(win(page), t(word)).waitFor();
  const noWin = (page) => page.locator(".appwin").waitFor({ state: "detached" });
  const closeWin = async (page) => {
    await pressIn(page, "window.close");
    await noWin(page);
  };
  const toast = (page, words) => page.locator(".undo-stack").getByText(words).first().waitFor();
  /** A list of the window by its name. */
  const listOf = (page, name) => win(page).getByRole("button", { name: new RegExp(`${name}$`) });
  const option = (page, name) => page.getByRole("option", { name, exact: true });
  const choose = async (page, name, value) => {
    await listOf(page, name).click();
    await option(page, value).click();
  };
  /** «Другое приложение»: its field for the name. */
  const another = async (page) => {
    await button(page, t("apps.other_add")).click();
    await inWin(page, t("rights.own"));
    return win(page).getByRole("textbox", { name: t("apps.key.name"), exact: true });
  };
  /** The code was typed on the page of Claude. */
  const typed = (s) => {
    s.places = but(s.places, { "claude-web": given(1, { last_seen: ago(0) }) });
    s.came = s.asks[0].id;
    s.asks = [];
  };

  const CLAUDE = t("apps.name.claude-web");
  const GPT = t("apps.name.chatgpt");
  const CODEX = t("apps.name.codex");
  const MCP = t("apps.mcp.name");
  const RESTART = t("apps.state.restart", { name: "Claude Code" });

  return {
    async "apps-page"(page) {
      const s = await appsPage(page);
      await atWidths(page, phone, (w) => shot(page, `apps${w}`));
      await hint(row(page, "chatgpt"));
      await shot(page, "apps-hint-site");
      await noHint(page);
      await menu(page, CLAUDE);
      await shot(page, "apps-menu");
      await page.keyboard.press("Escape");
      await menu(page, "Claude Code");
      await shot(page, "apps-menu-here");
      await page.getByRole("menuitem", { name: t("apps.do.off"), exact: true }).click();
      await toast(page, t("apps.said.off", { name: "Claude Code" }));
      await shot(page, "apps-toast-off");
      await press(page, "apps.do.connect", "Claude Code");
      await says(page, "claude-code", RESTART);
      await hint(row(page, "claude-code"));
      await shot(page, "apps-hint-wait");
      await noHint(page);
      await menu(page, CLAUDE, t("apps.do.off"));
      await inWin(page, t("apps.off.address"));
      await pic(page, "apps-ask-off");
      await pressIn(page, "apps.do.cancel");
      await noWin(page);
      await menu(page, MCP);
      await shot(page, "apps-menu-address");
      await page.keyboard.press("Escape");
      s.places = usual();
      await says(page, "claude-code", t("apps.state.connected"));
      await button(page, "Claude").click();
      await row(page, "claude-code").waitFor({ state: "detached" });
      await shot(page, "apps-folded");
    },
    async "apps-search"(page) {
      await service(page);
      await openPlace(page, "menu");
      await page.getByRole("searchbox", { name: t("settings.find"), exact: true }).fill("токен");
      await page.locator(".setwin .setlist > li").first().waitFor();
      await shot(page, "apps-search");
    },
    /** Nothing is found on the computer; nothing is connected; everything is. */
    async "apps-few-and-all"(page) {
      const s = await service(page);
      const cloud = { ...address(HOST), ...CLOSED };
      const sites = but(usual(), NO_SITE).filter((p) => p.kind === "site");
      const fresh = but(usual().slice(0, -1), { ...NO_SITE, "claude-code": OFF });
      const all = but(usual(), {
        "claude-desktop": on(1),
        codex: on(0),
        chatgpt: given(3, { last_seen: "2026-12-03T10:00:00Z" }),
      });
      for (const [name, state] of [
        ["apps-none", { places: sites, cloud }],
        ["apps-fresh", { places: fresh, cloud }],
        ["apps-all", { places: all, cloud: address(HOST) }],
      ]) {
        Object.assign(s, state);
        await openPlace(page, "apps");
        await listed(page);
        await shot(page, name);
      }
    },
    async "apps-many"(page) {
      const long = "lind-experiments-gpu-2026";
      const place = `claude-code@wsl:${long}`;
      const name = `Claude Code · ${long}`;
      const [first, ...rest] = withWsl();
      const s = await appsPage(page, {
        places: [
          first,
          inWsl("claude-code", long),
          ...rest,
          program("others", "vscode", "VS Code", { does: "ask" }),
          program("others", "opencode", "OpenCode", on(0)),
          program("others", "gemini", "Gemini CLI"),
          program("others", "kimi", "Kimi Code", { ...CALLED, last_seen: "2026-12-03T10:00:00Z" }),
          key(4, "Планировщик отчётов испытательной лаборатории", true, { last_seen: ago(1) }),
          key(5, "Скрипт выгрузки", false, { state: "waiting" }),
          ASLEEP,
        ],
        after: { [place]: byHand(long, "timeout") },
        seen: {
          "claude-code": [5, 3],
          opencode: [4, 2],
          kimi: [5, 3],
          [`grant:${made(1)}`]: [4, 3],
          [`grant:${made(2)}`]: [5, 0],
          [`grant:${made(4)}`]: [1, 1],
        },
      });
      await press(page, "apps.do.connect", name);
      await says(page, place, t("apps.state.step"));
      await atWidths(page, phone, (w) => shot(page, `apps-many${w}`));
      await button(page, t("apps.other_add")).scrollIntoViewIfNeeded();
      await shot(page, "apps-many-end");
      await hint(row(page, place));
      await shot(page, "apps-wsl-reason");
      await noHint(page);
      // the command of the step, then the first real call
      await press(page, "apps.do.show", name);
      await inWin(page, t("apps.step.wait"));
      await pic(page, "apps-step");
      await button(win(page), t("apps.copy_of", { what: t("apps.step.the_command") })).click();
      s.places = but(s.places, { [place]: { ...on(0), reason: null, step: null } });
      await inWin(page, t("apps.state.connected"));
      await pic(page, "apps-step-done");
    },
    async "apps-wsl"(page) {
      const { wait, go } = held();
      const s = await appsPage(page, { places: [...withWsl(), ASLEEP] });
      await atWidths(page, phone, (w) => shot(page, `apps-wsl${w}`));
      s.wait = wait;
      await press(page, "apps.all", "Claude");
      await says(page, "claude-desktop", t("apps.state.connecting"));
      await shot(page, "apps-connect-all");
      go();
      await says(page, "claude-desktop", t("apps.state.restart", { name: "Claude" }));
      s.places = s.places.map((p) => (p.fam === "claude" && p.state === "waiting" ? { ...p, ...on(0) } : p));
      await says(page, "claude-desktop", t("apps.state.connected"));
      await shot(page, "apps-connected");
    },
    async "apps-connect-all-site"(page) {
      await appsPage(page, { places: but(usual(), NO_SITE), cloud: { ...address(HOST), ...CLOSED } });
      await press(page, "apps.all", "ChatGPT");
      await page.getByRole("dialog", { name: GPT, exact: true }).waitFor();
      await pic(page, "apps-connect-all-site");
    },
    async "apps-asks"(page) {
      const s = await appsPage(page, { places: but(usual(), NO_SITE), asks: [asks(10)] });
      await says(page, "claude-web", t("apps.state.asks"));
      await atWidths(page, phone, (w) => shot(page, `apps-asks${w}`));
      await press(page, "apps.do.see", "Claude");
      await inWin(page, t("rights.own"));
      await pic(page, "apps-ask-ask");
      await choose(page, t("rights.own"), t("rights.deny"));
      await choose(page, t("rights.cloud"), t("rights.deny"));
      await pic(page, "apps-ask-nothing");
      await choose(page, t("rights.own"), t("rights.service"));
      // closing would drop the choice: the foot asks
      await pressIn(page, "window.close");
      await inWin(page, t("apps.own.lose_choice"));
      await pic(page, "apps-ask-guard");
      await pressIn(page, "apps.own.back");
      await pressIn(page, "apps.ask.allow");
      await inWin(page, CODE);
      await pic(page, "apps-ask-code");
      await closeWin(page);
      await page.locator(".apps__ask .apps__code").waitFor();
      await shot(page, "apps-code");
      typed(s);
      await toast(page, t("apps.said.connected", { name: CLAUDE }));
      await shot(page, "apps-ask-yes");
    },
    async "apps-asks-other"(page) {
      const late = asks(12, { age_seconds: 200 });
      await appsPage(page, { places: but(usual(), NO_SITE), asks: [late, asks(11, ODD)] });
      await hint(page.locator(".apps__ask").first());
      await shot(page, "apps-asks-other");
      await noHint(page);
      await press(page, "apps.do.see", ODD.redirect_host);
      await inWin(page, t("rights.own"));
      await pic(page, "apps-ask-odd");
      await pressIn(page, "apps.ask.refuse");
      await toast(page, t("apps.said.refused", { name: ODD.redirect_host }));
      await shot(page, "apps-ask-no");
    },
    async "apps-waiting"(page) {
      await appsPage(page, {
        places: [
          ...but(withWsl(), { ...NO_SITE, "claude-code": WAITS, "claude-desktop": BUSY, codex: WAITS }),
          program("others", "vscode", "VS Code", { ...WAITS, does: "ask" }),
          key(5, "Скрипт выгрузки", false, { state: "waiting" }),
        ],
        after: { "claude-code@wsl:work": byHand("work", "timeout") },
      });
      await press(page, "apps.do.connect", "Claude Code · work");
      await says(page, "claude-code@wsl:work", t("apps.state.step"));
      // the address is open already: only the page of the site is left
      await press(page, "apps.do.connect", CLAUDE);
      await inWin(page, t("apps.site.add_claude_sub"));
      await pic(page, "apps-site-short");
      await pressIn(page, "apps.site.add_claude_do");
      await offers(page, "apps.site.copy_link");
      await pic(page, "apps-site-waiting");
      await closeWin(page);
      await atWidths(page, phone, (w) => shot(page, `apps-waiting${w}`));
    },
    async "apps-troubles"(page) {
      const gone = { state: "failed", action: "retry", reason: "address_down" };
      const restored = { state: "restored", action: "renew", menu: ["disconnect"], last_seen: null };
      await appsPage(page, {
        places: but(withWsl(), {
          "claude-code": OFF,
          "claude-web": gone,
          codex: FOREIGN,
          cursor: PASTE,
          [`key:${made(2)}`]: restored,
        }),
        cloud: { ...address(HOST), state: "error", detail: LOST },
        after: {
          "claude-code": refused("github"),
          "claude-desktop": refused("no_write"),
          "codex@wsl:Debian": byHand("Debian", "refused"),
        },
      });
      // what stands in the way is known already: its window opens at once
      await press(page, "apps.do.connect", `${CODEX} · Windows`);
      await inWin(page, t("apps.twice.now"));
      await pic(page, "apps-twice");
      await closeWin(page);
      await press(page, "apps.do.connect", "Cursor");
      await inWin(page, t("apps.step.wait"));
      await pic(page, "apps-step-cursor");
      await button(win(page), t("apps.copy_of", { what: t("apps.step.the_text") })).click();
      await pressIn(page, "apps.do.done");
      await noWin(page);
      await press(page, "apps.do.connect", "Claude Code · Windows");
      await says(page, "claude-code", t("apps.state.failed"));
      await press(page, "apps.do.connect", t("apps.name.claude-desktop"));
      await says(page, "claude-desktop", t("apps.state.failed"));
      // the site comes last with its own window
      await press(page, "apps.all", "ChatGPT");
      await page.getByRole("dialog", { name: GPT, exact: true }).waitFor();
      await closeWin(page);
      await says(page, "codex", t("apps.state.here"));
      await atWidths(page, phone, (w) => shot(page, `apps-troubles${w}`));
      await hint(row(page, "claude-code"));
      await shot(page, "apps-hint-fail");
    },
    async "apps-no-list"(page) {
      const { wait, go } = held();
      const s = await service(page);
      await open(page, "/ui/");
      Object.assign(s, { down: "loading", wait });
      // not open(): it waits for the answer that does not come
      const load = async () => {
        await page.goto(`${base}/ui/?settings=apps`);
        await page.locator(".setwin .setview__page").waitFor();
      };
      await load();
      await page.locator(".apps .setitem").first().waitFor();
      await shot(page, "apps-loading");
      go();
      for (const down of ["failed", "offline"]) {
        s.down = down;
        await load();
        await button(page.locator(".apps"), t("region.retry")).waitFor();
        await shot(page, `apps-${down}`);
      }
    },
    /** The way to a site from nothing: Tailscale, the page of Claude, the rights, the code. */
    async "apps-site"(page) {
      const cloud = { ...address(HOST), ...CLOSED };
      const s = await appsPage(page, { places: but(usual(), NO_SITE), cloud, start: SIGN_IN });
      await press(page, "apps.do.connect", CLAUDE);
      await inWin(page, t("apps.site.sign_sub"));
      const pair = win(page).locator(".modal__foot:has(> .apps__link) > .button");
      const widths = await pair.evaluateAll((buttons) => buttons.map((b) => b.offsetWidth));
      if (widths.length !== 2 || Math.abs(widths[0] - widths[1]) > 1)
        throw new Error(`The link changed the button pair: ${widths}`);
      await pic(page, "apps-site-sign");
      await hint(win(page));
      await pic(page, "apps-site-hint");
      await noHint(page);
      await pressIn(page, "apps.site.sign_do");
      await inWin(page, t("apps.site.back"));
      await pic(page, "apps-site-sign-wait");
      s.cloud = { ...s.cloud, ...APPROVE };
      await offers(page, "apps.site.allow_do");
      await pic(page, "apps-site-allow");
      s.cloud = { ...s.cloud, ...CHECKING };
      await inWin(page, t("apps.site.getting"));
      await pic(page, "apps-site-getting");
      s.cloud = { ...s.cloud, ...PORT };
      await offers(page, "apps.do.again");
      await pic(page, "apps-site-failed");
      s.start = address(HOST);
      await pressIn(page, "apps.do.again");
      await offers(page, "apps.site.add_claude_do");
      await pic(page, "apps-site-ready");
      // the time runs out before Claude has come
      s.window = 2;
      await pressIn(page, "apps.site.add_claude_do");
      await inWin(page, t("apps.state.late", { name: "Claude" }));
      await pic(page, "apps-site-nobody");
      await closeWin(page);
      await shot(page, "apps-nobody");
      s.window = 600;
      await press(page, "apps.do.again", CLAUDE);
      await pressIn(page, "apps.do.again");
      s.asks = [asks(10)];
      await offers(page, "apps.ask.allow");
      await inWin(page, t("rights.own"));
      await pic(page, "apps-site-ask");
      await pressIn(page, "apps.ask.allow");
      await inWin(page, CODE);
      await pic(page, "apps-site-code");
      typed(s);
      await offers(page, "apps.do.done");
      await pic(page, "apps-site-done");
    },
    async "apps-site-other"(page) {
      const cloud = { ...address(HOST), ...CLOSED };
      const start = { ...CLOSED, detail: FUNNEL };
      const s = await appsPage(page, { places: but(usual(), NO_SITE), cloud, start });
      await press(page, "apps.do.connect", CLAUDE);
      await pressIn(page, "apps.site.sign_do");
      await inWin(page, t("apps.site.forbidden"));
      await pic(page, "apps-site-refused");
      await closeWin(page);
      s.cloud = address(HOST);
      await openPlace(page, "apps");
      await listed(page);
      await press(page, "apps.do.connect", GPT);
      await inWin(page, t("apps.site.add_gpt_sub"));
      await pic(page, "apps-site-gpt");
      await pressIn(page, "apps.site.add_gpt_do");
      await offers(page, "apps.site.copy_address");
      await pic(page, "apps-site-gpt-wait");
    },
    /** «Свой адрес», then what led to the earlier one. */
    async "apps-address"(page) {
      const s = await appsPage(page, {
        places: [...usual(), key(6, "Заметки", true, { last_seen: ago(2) })],
      });
      const field = win(page).getByRole("textbox", { name: t("apps.own.address"), exact: true });
      // whoever gets the copy may sign in, and the row says until when
      await button(page, t("apps.mcp.copy")).click();
      await page.locator(".apps__mcp .setitem__note").waitFor();
      await atWidths(page, phone, (w) => shot(page, `apps-address-wait${w}`));
      await menu(page, MCP, t("apps.mcp.own"));
      await field.waitFor();
      await pic(page, "apps-address");
      await field.fill(`${OWN_HOST}/other`);
      await pressIn(page, "apps.do.save");
      await inWin(page, t("apps.own.bad"));
      await pic(page, "apps-address-bad");
      s.start = { state: "error", detail: "the address does not answer" };
      await field.fill("amemo.example.org");
      await pressIn(page, "apps.do.save");
      await inWin(page, t("apps.own.other"));
      await pic(page, "apps-address-silent");
      s.start = {};
      const changed = { state: "failed", action: "renew", reason: "address_changed" };
      s.places = but(s.places, { "claude-web": changed });
      await field.fill(`${OWN_HOST}/mcp`);
      await pressIn(page, "apps.do.save");
      await toast(page, t("apps.state.moved"));
      await says(page, "claude-web", t("apps.state.moved"));
      await button(page, `${t("apps.do.connect")}, Заметки`).waitFor();
      await atWidths(page, phone, (w) => shot(page, `apps-moved${w}`));
      await menu(page, MCP, t("apps.mcp.own"));
      await field.waitFor();
      await pic(page, "apps-address-own");
    },
    async "apps-crystals"(page) {
      await appsPage(page);
      await rights.fake(page, rights.rows, "claude-code");
      await menu(page, "Claude Code", t("apps.do.crystals"));
      await inWin(page, t("rights.another"));
      await pic(page, "apps-app-crystals");
      await hint(win(page).locator(".setitem").first());
      await pic(page, "apps-app-crystals-hint");
      await noHint(page);
      await listOf(page, t("rights.another")).click();
      await option(page, "Работа").waitFor();
      await pic(page, "apps-app-crystals-more");
      await option(page, "Работа").click();
      await option(page, t("rights.read")).click();
      await listOf(page, "Работа").waitFor();
      await pic(page, "apps-app-crystals-apart");
      await pressIn(page, "rights.done");
      await noWin(page);
      for (const [name, n, picture] of [
        [CLAUDE, 1, "apps-crystals"],
        ["Zed", 2, "apps-crystals-key"],
      ]) {
        await rights.fake(page, rights.rows, `grant:${made(n)}`);
        await menu(page, name, t("apps.do.crystals"));
        await inWin(page, t("rights.another"));
        await pic(page, picture);
        await closeWin(page);
      }
    },
    /** «Другое приложение» on this computer: the form, the key, its three texts, the first call. */
    async "apps-other"(page) {
      const { wait, go } = held();
      const s = await appsPage(page);
      const name = await another(page);
      await pic(page, "apps-other");
      await name.fill("zed");
      await pressIn(page, "apps.key.make");
      await inWin(page, t("apps.key.taken"));
      await pic(page, "apps-other-taken");
      await name.fill("Планировщик");
      await pic(page, "apps-other-typed");
      await pressIn(page, "window.close");
      await inWin(page, t("apps.own.lose"));
      await pic(page, "apps-other-lose");
      await pressIn(page, "apps.own.back");
      await hint(win(page).locator(".settings__row").nth(1));
      await pic(page, "apps-other-hint");
      await noHint(page);
      await listOf(page, t("apps.key.where")).click();
      await option(page, t("apps.at.net")).waitFor();
      await pic(page, "apps-other-where");
      await option(page, t("apps.at.net")).click();
      await pic(page, "apps-other-internet");
      await choose(page, t("apps.key.where"), t("apps.at.here"));
      await choose(page, t("rights.cloud"), t("rights.deny"));
      await pic(page, "apps-other-crystals");
      s.wait = wait;
      await pressIn(page, "apps.key.make");
      await win(page).locator(".modal__foot .button > span + .setwheel").waitFor();
      await pic(page, "apps-other-making");
      go();
      await inWin(page, t("apps.step.wait"));
      await pic(page, "apps-other-key");
      const secret = win(page).locator(".settings__row", { hasText: t("apps.key.key") });
      await hint(secret.first());
      await pic(page, "apps-other-key-hint");
      await noHint(page);
      for (const form of ["vscode", "command"]) {
        await choose(page, t("apps.key.paste"), t(`apps.key.${form}`));
        if (form === "command") await listOf(page, t("apps.key.terminal")).waitFor();
        await pic(page, `apps-other-${form}`);
      }
      // nothing was copied: the foot asks
      await pressIn(page, "window.close");
      await inWin(page, t("apps.key.lose"));
      await pic(page, "apps-other-guard");
      await pressIn(page, "apps.own.back");
      Object.assign(s.places.at(-1), { state: "connected", last_seen: ago(0) });
      await inWin(page, t("apps.state.connected"));
      await pic(page, "apps-other-seen");
    },
    /** The same for the internet, while there is no address: Tailscale first. */
    async "apps-other-net"(page) {
      const cloud = { ...address(HOST), ...CLOSED };
      const s = await appsPage(page, {
        places: but(usual(), NO_SITE),
        cloud,
        start: SIGN_IN,
        check: false,
      });
      const name = await another(page);
      await name.fill("Заметки");
      await choose(page, t("apps.key.where"), t("apps.at.net"));
      await pressIn(page, "apps.do.next");
      await offers(page, "apps.site.sign_do");
      await pic(page, "apps-other-sign");
      await pressIn(page, "apps.site.sign_do");
      await inWin(page, t("apps.site.back"));
      s.cloud = { ...s.cloud, ...APPROVE };
      await offers(page, "apps.site.allow_do");
      await pic(page, "apps-other-allow");
      s.cloud = address(HOST);
      // the key is made by itself, and nobody answers at the address yet
      await inWin(page, t("apps.state.down"));
      await pic(page, "apps-other-silent");
      s.check = true;
      await pressIn(page, "apps.do.again");
      await inWin(page, t("apps.step.wait"));
      await pic(page, "apps-other-web");
    },
    async "apps-other-limit"(page) {
      const keys = Array.from({ length: 20 }, (_, i) => key(40 + i, `Скрипт ${i + 1}`, false, on(i)));
      await appsPage(page, { places: [...usual().slice(0, -1), ...keys] });
      await button(page, t("apps.other_add")).click();
      await inWin(page, t("apps.key.limit"));
      await pic(page, "apps-other-limit");
    },
    /** The second step of the first launch: the same rows in a window. */
    async "apps-first"(page) {
      const places = but(usual().slice(0, -1), { ...NO_SITE, "claude-code": OFF });
      await service(page, { due: true, places, cloud: { ...address(HOST), ...CLOSED } });
      await page.goto(`${base}/ui/`);
      await page.locator(".shell").waitFor();
      await offers(page, "apps.first.later");
      await listed(page);
      await atWidths(page, phone, (w) => pic(page, `apps-first${w}`));
      await press(page, "apps.do.connect", "Claude Code");
      await says(page, "claude-code", RESTART);
      await pic(page, "apps-first-some");
      await pressIn(page, "apps.do.done");
      await noWin(page);
    },
  };
};
