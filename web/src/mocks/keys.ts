// The private key addresses (net-5) on the sample: states change as the service changes them; no secret is kept.
import { HttpResponse, http } from "msw";
import { shownId } from "../features/settings/identity/api";
import { db } from "./db";

/** Ids of the sample: the key made here, the one after «Новый ключ», the one entered by words. */
export const SAMPLE_IDS = {
  made: "jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0",
  renewed: "Qm9yaXNfQnJvd25fa2V5X2Zvcl90aGVfc2FtcGxlXzE",
  entered: "UdHpxOQjVGOYqCspVShRsP00DkAlaoiDmmeZrKs4SZM",
};
/** The 12 words the sample shows (BIP-39 of 16 zero bytes). */
export const SAMPLE_WORDS = [...Array(11).fill("abandon"), "about"];
export const SAMPLE_PASSWORD = "липа-Кедр-47-ольха";

const refused = (status: number, code: string, extra: Record<string, unknown> = {}) =>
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
    computers: [],
    asks: [],
    personal: db.records.length,
  };
}

const keyFile = () => ({
  format: "amem.secret/1",
  set: "mldsa44-ed25519",
  id: db.key.id,
  at: "2026-12-24T05:02:11Z",
  kdf: { name: "argon2id", memory: 262144, passes: 3, lanes: 1, salt: "c2FsdHNhbHRzYWx0c2FsdA" },
  nonce: "bm9uY2Vub25jZW5v",
  box: "Ym94",
});

const body = async (request: Request) => (await request.json()) as Record<string, unknown>;

export const keyHandlers = [
  http.get("/api/v1/identity", () => HttpResponse.json(identityView())),
  http.post("/api/v1/identity/window", () => HttpResponse.json({ window: "w-sample" })),
  http.post("/api/v1/identity/make", () => {
    if (db.key.state !== "none") return refused(409, "key_exists");
    Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made, saved: null });
    db.save();
    return HttpResponse.json(identityView());
  }),
  http.post("/api/v1/identity/save", async ({ request }) => {
    const { password } = await body(request);
    if (db.key.state === "open") {
      if (typeof password !== "string" || [...password].length < 12)
        return refused(400, "short", { count: 12 - [...String(password ?? "")].length });
      if (/^(qwerty|password|12345)/i.test(password)) return refused(400, "simple");
    } else if (db.key.state !== "locked") return refused(409, "not_open");
    return HttpResponse.json(keyFile(), {
      headers: {
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="amemo-key-${shownId(db.key.id).slice(0, 4)}.json"`,
      },
    });
  }),
  http.post("/api/v1/identity/saved", async ({ request }) => {
    const { password } = await body(request);
    if (password !== SAMPLE_PASSWORD) return refused(400, "wrong_password");
    Object.assign(db.key, { state: "locked", saved: "2026-12-24T05:02:11Z" });
    db.save();
    return HttpResponse.json(identityView());
  }),
  http.post("/api/v1/identity/words", async ({ request }) => {
    const { opener } = await body(request);
    if (db.key.state !== "locked") return refused(409, "not_saved");
    if ((opener as { password?: string } | undefined)?.password !== SAMPLE_PASSWORD)
      return refused(400, "wrong_password");
    return HttpResponse.json({
      id: db.key.id,
      shown: shownId(db.key.id),
      words: SAMPLE_WORDS,
      check: [3, 7, 12],
    });
  }),
  http.post("/api/v1/identity/words/check", async ({ request }) => {
    const { words } = (await body(request)) as { words: Record<string, string> };
    for (const n of [3, 7, 12])
      if ((words[String(n)] ?? "").trim().toLowerCase() !== SAMPLE_WORDS[n - 1])
        return HttpResponse.json({ ok: false, n });
    return HttpResponse.json({ ok: true });
  }),
  http.post("/api/v1/identity/enter", async ({ request }) => {
    const { opener, yes, without } = (await body(request)) as {
      opener: { words?: string; file?: string; password?: string };
      yes?: boolean;
      without?: boolean;
    };
    const personal = db.records.length;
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
      return HttpResponse.json({
        id,
        shown: shownId(id),
        case: "yours",
        personal,
        done: true,
        identity: identityView(),
      });
    }
    let file: { id?: string } = {};
    try {
      file = JSON.parse(opener.file ?? "");
    } catch {
      return refused(400, "not_file");
    }
    const id = file.id ?? "";
    if (!shownId(id)) return refused(400, "not_file");
    if (without) {
      db.key.was = [id, ...db.key.was];
      db.save();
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
    const found = {
      id,
      shown: shownId(id),
      case: "connect",
      personal,
      name: db.person.name,
      count: personal,
      crystals: [],
    };
    if (!yes) return HttpResponse.json(found);
    if (db.key.id) db.key.was = [db.key.id, ...db.key.was];
    Object.assign(db.key, { state: "locked", id, saved: "2026-12-24T05:02:11Z" });
    db.save();
    return HttpResponse.json({ ...found, done: true, identity: identityView() });
  }),
  http.post("/api/v1/identity/new", () => {
    if (db.key.id) db.key.was = [db.key.id, ...db.key.was];
    Object.assign(db.key, { state: "open", id: SAMPLE_IDS.renewed, saved: null });
    db.save();
    return HttpResponse.json(identityView());
  }),
];
