// The private key addresses (net-5) on the sample: states change as the service changes them; no secret is kept.
// Like the service, every address with the secret wants a one-time value from /identity/window, and «Ввести ключ»
// takes only a document with the fields of a key file. Tests steer the rest through keyMock.
import { HttpResponse, http } from "msw";
import { shownId } from "../features/settings/identity/api";
import { db, MADE_ID } from "./db";

/** Ids of the sample: the key made here, the one after «Новый ключ», the one entered by words, a key file. */
export const SAMPLE_IDS = {
  made: MADE_ID,
  renewed: "Qm9yaXNfQnJvd25fa2V5X2Zvcl90aGVfc2FtcGxlXzE",
  entered: "UdHpxOQjVGOYqCspVShRsP00DkAlaoiDmmeZrKs4SZM",
  file: "H3YBM9knk9qkKm9egAPZB5VOVkOIUKTp4TvakOiGW7w",
};
/** The 12 words the sample shows (BIP-39 of 16 zero bytes). */
export const SAMPLE_WORDS = [...Array(11).fill("abandon"), "about"];
export const SAMPLE_PASSWORD = "липа-Кедр-47-ольха";

/** A key file of the sample: the open fields of amem.secret/1 (tests/fixtures/amem-secret-1.json of the service). */
export function sampleKeyFile(id = SAMPLE_IDS.file) {
  return {
    format: "amem.secret/1",
    set: "mldsa44-ed25519",
    id,
    at: "2026-12-24T05:02:11Z",
    kdf: { name: "argon2id", memory: 262144, passes: 3, lanes: 1, salt: "JVfZAX-jgwcS-K3QEsqpKA" },
    nonce: "0LErr0GLdoiWoqJl",
    box: "0VvOgf9UQbgMk6LSpJcpqUA8UwP",
  };
}

/** What a test may set: the next answer of one address, the case and the person of a key file. */
export const keyMock = {
  windows: new Set<string>(),
  /** POST /identity/window answered so far */
  opened: 0,
  /** the next answer of the address (a path after /identity/) is this refusal, once */
  refuse: {} as Record<string, { status: number; code: string; extra?: Record<string, unknown> } | undefined>,
  /** GET /identity asks (net-6): a server names an id of this person made on another computer */
  asks: [] as {
    kind: "made_on";
    crystal: string;
    crystal_name?: string | null;
    name: string | null;
    id?: string | null;
    shown?: string | null;
  }[],
  /** the key file belongs to «Анна» with records under another key here: «Это вы?» */
  isYou: false,
  /** crystals in the key file: the window must not list them (net-10) */
  crystals: [] as string[],
  /** the rows of the key file after the key is written: «Подключить» each (net-10) */
  join: [] as { id: string; name: string; url: string; connected: boolean }[],
  /** the name in the key file; null — a file saved by a person without a name */
  name: "Анна" as string | null,
  /** «Компьютеры» (net-6): rows of GET /identity; the bodies of POST …/revoke and …/mine */
  computers: [] as Record<string, unknown>[],
  sent: [] as { path: string; body: Record<string, unknown> }[],
  /** the answer of POST …/revoke: after — simple_password or key_was_open */
  after: "simple_password",
  reset() {
    keyMock.windows.clear();
    keyMock.opened = 0;
    keyMock.refuse = {};
    keyMock.isYou = false;
    keyMock.asks = [];
    keyMock.crystals = [];
    keyMock.join = [];
    keyMock.name = "Анна";
    keyMock.computers = [];
    keyMock.sent = [];
    keyMock.after = "simple_password";
  },
};

export const refused = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, ...extra },
    { status, headers: { "content-type": "application/problem+json" } },
  );

export function identityView() {
  const { id, state, saved, was } = db.key;
  return {
    ...db.person,
    id,
    shown: id ? shownId(id) : null,
    key: { state, saved },
    was: was.map((w) => ({ id: w, shown: shownId(w) })),
    waiting: [],
    computers: keyMock.computers,
    asks: keyMock.asks,
    personal: db.records.length,
  };
}

/** GET /identity card_step (a20): the first step is due without a key; with one, or once
 * the person went on without it, it is passed. */
export function cardStep(): "due" | "cannot" | "passed" {
  const { state, skipped } = db.key;
  if (skipped || (state !== "none" && state !== "no_work")) return "passed";
  return state === "none" ? "due" : "cannot";
}

const body = async (request: Request) => (await request.json()) as Record<string, unknown>;

/** The refusal a test asked for, or `window` when the value is not one the mock gave. */
export function gate(end: string, data: Record<string, unknown>) {
  const asked = keyMock.refuse[end];
  if (asked) {
    keyMock.refuse[end] = undefined;
    return refused(asked.status, asked.code, asked.extra);
  }
  if (typeof data.window !== "string" || !keyMock.windows.has(data.window)) return refused(403, "window");
  return null;
}

const FILE_FIELDS = ["at", "box", "format", "id", "kdf", "nonce", "set"];

/** The document of a key file, as the service reads it: the seven fields and a known format, else not_file. */
function keyFileOf(text: string | undefined): { id: string } | null {
  try {
    const file = JSON.parse(text ?? "");
    if (Object.keys(file).sort().join() !== FILE_FIELDS.join() || file.format !== "amem.secret/1")
      return null;
    return shownId(file.id) ? file : null;
  } catch {
    return null;
  }
}

export const keyHandlers = [
  http.get("/api/v1/identity", () => HttpResponse.json({ ...identityView(), card_step: cardStep() })),
  http.post("/api/v1/identity/window", () => {
    const value = `w-${++keyMock.opened}`;
    keyMock.windows.add(value);
    return HttpResponse.json({ window: value });
  }),
  http.post("/api/v1/identity/make", () => {
    const asked = keyMock.refuse.make;
    if (asked) {
      keyMock.refuse.make = undefined;
      return refused(asked.status, asked.code, asked.extra);
    }
    if (db.key.state !== "none") return refused(409, "key_exists");
    Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made, saved: null });
    db.save();
    return HttpResponse.json(identityView());
  }),
  http.post("/api/v1/identity/id", async ({ request }) => {
    const data = await body(request);
    const ask = keyMock.asks.find((a) => a.crystal === data.crystal);
    if (!ask?.id || ask.id !== data.id) return refused(409, "changed");
    keyMock.sent.push({ path: "id", body: data });
    keyMock.asks = [];
    Object.assign(db.key, { state: "absent", id: ask.id, saved: null });
    db.save();
    return HttpResponse.json(identityView());
  }),
  http.post("/api/v1/identity/save", async ({ request }) => {
    const data = await body(request);
    const stop = gate("save", data);
    if (stop) return stop;
    const { password } = data;
    if (db.key.state === "open") {
      if (typeof password !== "string" || [...password].length < 12)
        return refused(400, "short", { count: 12 - [...String(password ?? "")].length });
      if (/^(qwerty|password|12345)/i.test(password)) return refused(400, "simple");
    } else if (db.key.state !== "locked") return refused(409, "not_open");
    return HttpResponse.json(sampleKeyFile(db.key.id ?? SAMPLE_IDS.made), {
      headers: {
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="amemo-key-${shownId(db.key.id).slice(0, 4)}.json"`,
      },
    });
  }),
  http.post("/api/v1/identity/saved", async ({ request }) => {
    const data = await body(request);
    const stop = gate("saved", data);
    if (stop) return stop;
    if (data.password !== SAMPLE_PASSWORD) return refused(400, "wrong_password");
    keyMock.windows.delete(data.window as string);
    Object.assign(db.key, { state: "locked", saved: "2026-12-24T05:02:11Z" });
    db.save();
    return HttpResponse.json(identityView());
  }),
  http.post("/api/v1/identity/words", async ({ request }) => {
    const data = await body(request);
    const stop = gate("words", data);
    if (stop) return stop;
    if (db.key.state !== "locked") return refused(409, "not_saved");
    if ((data.opener as { password?: string } | undefined)?.password !== SAMPLE_PASSWORD)
      return refused(400, "wrong_password");
    return HttpResponse.json({
      id: db.key.id,
      shown: shownId(db.key.id),
      words: SAMPLE_WORDS,
      check: [3, 7, 12],
    });
  }),
  http.post("/api/v1/identity/words/check", async ({ request }) => {
    const data = await body(request);
    const stop = gate("words/check", data);
    if (stop) return stop;
    const words = data.words as Record<string, string>;
    for (const n of [3, 7, 12])
      if ((words[String(n)] ?? "").trim().toLowerCase() !== SAMPLE_WORDS[n - 1])
        return HttpResponse.json({ ok: false, n });
    keyMock.windows.delete(data.window as string);
    return HttpResponse.json({ ok: true });
  }),
  http.post("/api/v1/identity/enter", async ({ request }) => {
    const data = await body(request);
    const stop = gate("enter", data);
    if (stop) return stop;
    const { opener, yes, without } = data as {
      opener: { words?: string; file?: string; password?: string };
      yes?: boolean;
      without?: boolean;
    };
    const personal = db.records.length;
    const spend = () => keyMock.windows.delete(data.window as string);
    if (opener.words !== undefined) {
      const words = opener.words.trim().toLowerCase().split(/\s+/);
      const bad = words.findIndex((w) => !/^[a-z]+$/.test(w));
      if (bad >= 0) return refused(400, "word_wrong", { n: bad + 1 });
      if (words.length !== 12) return refused(400, "words_wrong");
      const id = SAMPLE_IDS.entered;
      if (id === db.key.id) return refused(409, "same_key");
      if (!yes)
        return HttpResponse.json({
          id,
          shown: shownId(id),
          case: "yours",
          personal,
          name: null,
          count: null,
        });
      if (db.key.id) db.key.was = [db.key.id, ...db.key.was];
      Object.assign(db.key, { state: "open", id, saved: null });
      db.save();
      spend();
      return HttpResponse.json({
        id,
        shown: shownId(id),
        case: "yours",
        personal,
        done: true,
        identity: identityView(),
      });
    }
    const file = keyFileOf(opener.file);
    if (!file) return refused(400, "not_file");
    const id = file.id;
    if (without) {
      db.key.was = [id, ...db.key.was];
      db.save();
      spend();
      return HttpResponse.json({
        id,
        shown: shownId(id),
        case: "before",
        done: true,
        before: shownId(id),
        identity: identityView(),
      });
    }
    if (opener.password !== SAMPLE_PASSWORD) return refused(400, "wrong_password");
    if (id === db.key.id) return refused(409, "same_key");
    const found = keyMock.isYou
      ? {
          id,
          shown: shownId(id),
          case: "is_you",
          personal,
          name: "Анна",
          count: 12,
          crystals: keyMock.crystals,
        }
      : {
          id,
          shown: shownId(id),
          case: "connect",
          personal,
          name: keyMock.name,
          count: keyMock.name ? 412 : null,
          crystals: keyMock.crystals,
        };
    if (!yes) return HttpResponse.json(found);
    if (db.key.id) db.key.was = [db.key.id, ...db.key.was];
    Object.assign(db.key, { state: "locked", id, saved: "2026-12-24T05:02:11Z" });
    db.save();
    spend();
    return HttpResponse.json({ ...found, done: true, identity: identityView(), join: keyMock.join });
  }),
  http.post("/api/v1/identity/computers/link", async ({ request }) => {
    const data = await body(request);
    const stop = gate("link", data);
    if (stop) return stop;
    const { password } = (data.opener ?? {}) as { password?: string };
    if (db.key.state === "locked" && password !== SAMPLE_PASSWORD) return refused(400, "wrong_password");
    keyMock.windows.delete(data.window as string);
    keyMock.sent.push({ path: "link", body: data });
    return HttpResponse.json({
      link: "amemo-add:eyJ2IjoxfQ",
      expires_at: "2026-12-27T10:00:00Z",
      crystals: [
        { crystal: "c1", name: "Лаборатория", state: "ready" },
        { crystal: "c2", name: "Кухня", state: "unreachable" },
      ],
    });
  }),
  http.post("/api/v1/identity/computers/:key/revoke", async ({ request, params }) => {
    const data = await body(request);
    keyMock.sent.push({ path: `revoke/${params.key}`, body: data });
    keyMock.computers = keyMock.computers.map((c) =>
      c.key === params.key
        ? { ...c, state: data.opener ? "revoked" : "closed", revoked: "2026-12-26T10:00:00Z" }
        : c,
    );
    return HttpResponse.json({
      crystals: [
        { crystal: "c1", name: "Лаборатория", state: "closed" },
        { crystal: "c2", name: "Кухня", state: "waiting" },
      ],
      signed: !!data.opener,
      after: keyMock.after,
    });
  }),
  http.post("/api/v1/identity/computers/:key/mine", async ({ request, params }) => {
    const data = await body(request);
    keyMock.sent.push({ path: `mine/${params.key}`, body: data });
    keyMock.computers = keyMock.computers.map((c) => (c.key === params.key ? { ...c, state: "other" } : c));
    return HttpResponse.json({ vouched: data.yes === true });
  }),
  http.post("/api/v1/identity/new", async ({ request }) => {
    const data = await body(request);
    const stop = gate("new", data);
    if (stop) return stop;
    if (db.key.id) db.key.was = [db.key.id, ...db.key.was];
    Object.assign(db.key, { state: "open", id: SAMPLE_IDS.renewed, saved: null });
    db.save();
    keyMock.windows.delete(data.window as string);
    keyMock.sent.push({ path: "new", body: data });
    return HttpResponse.json(identityView());
  }),
];
