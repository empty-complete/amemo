// The same invented questions the browser mock shows. No scene answers a real request.
import { NEED_KINDS, samples, worked, workedView } from "../src/mocks/needSamples.ts";

// «Оставить?» is asked only of a kind the person himself set to «always»: it has a picture of its own
const ALL = [...NEED_KINDS.filter((kind) => kind !== "rule"), "double"];

export async function newsScene(page, scene, lang = "ru") {
  let rows = scene === "all" ? ALL.flatMap(samples) : samples(scene === "done" ? "usual" : scene);
  if (scene === "crowded") {
    let apart = 0;
    rows = rows.filter((r) => !["two_values", "refuted"].includes(r.kind) || ++apart <= 3);
  }
  if (lang === "en" && scene === "three") {
    rows[0].refs[0].title = "Height of the tower";
    rows[0].place.title = "Cable car manual";
    rows[0].place.quote = "Tower 4 is 14 m high";
    rows[1].refs[0].title = "Cable car to Tea Mountain";
    for (const row of rows) if (row.crystal) row.crystal = { ...row.crystal, name: "Main" };
  }
  const state = { rows, fail: false, already: false, loading: false, down: false, gone: new Set() };
  const today = { linked: 2, merged: 1, typos: 1, tidied: 1 };
  const things = scene === "done" ? worked([[0, today]]) : [];
  const problem = (route, code, info = {}) =>
    route.fulfill({ status: 409, json: { title: code, code, status: 409, ...info } });
  await page.route("**/api/v1/needs", async (route) => {
    if (state.loading) await new Promise((resolve) => (state.resume = resolve));
    if (state.down) return route.fulfill({ status: 503, json: { code: "db_unavailable" } });
    const items = state.rows.filter((row) => !state.gone.has(row.key));
    const done = { any: things.length > 0, fresh: state.seen ? 0 : things.length };
    return route.fulfill({ json: { items, count: items.length, crystals: [], failed: [], done } });
  });
  await page.route(
    (url) => url.pathname === "/api/v1/catalyst/done",
    (route) => route.fulfill({ json: workedView(things, new URL(route.request().url())) }),
  );
  await page.route("**/api/v1/catalyst/done/seen", (route) => {
    state.seen = true;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/v1/needs/*", (route) => {
    if (state.fail) return problem(route, "changed");
    if (state.already) return problem(route, "already", { answer: "right", who: { name: "Ирина Волкова" } });
    state.gone.add(decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1)));
    return route.fulfill({ json: { undo: "0194a3c0-0000-7000-8000-000000000022" } });
  });
  // Enough data for the citation buttons. These documents belong to the invented example.
  await page.route("**/api/v1/objects/*000000000700*", (route) =>
    route.fulfill({ json: { pages: 36, versions: [], media_type: "application/pdf" } }),
  );
  return state;
}

export async function atWidths(page, phone, callback) {
  const size = page.viewportSize();
  for (const width of phone ? [390] : [1440, 1024]) {
    await page.setViewportSize({ width, height: size.height });
    await callback(width === 1024 ? "-1024" : "");
  }
  await page.setViewportSize(size);
}
