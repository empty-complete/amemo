// A look into the installed WebView2, by hand only: desktop.yml, workflow_dispatch with `probe`, job `probe`.
// Which keys and mouse buttons reach the page and whether preventDefault holds the program's own action; what
// a second transparent window does; which global shortcuts are free. One table in the job summary, and JSON.
//
// Keys and presses are real ones of Windows (webview-hands.cs): events of the debug port skip the handling of
// the shell. The second window and the shortcuts belong to the helper of a build with the cargo feature
// `probe` (desktop/src-tauri/src/probe.rs). A question that fails is a line «not asked: why» and stops
// nothing; the job is red only when the program did not start.
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { release, version } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { mainWindow, strangers } from "./webview-windows.ts";

const { APP_EXE: exe, RUNNER_TEMP: temp, PROBE_REPORT: report, GITHUB_STEP_SUMMARY: summary } = process.env;
if (process.platform !== "win32" || !exe || !temp || !report) throw new Error("only for desktop.yml");

const here = dirname(fileURLToPath(import.meta.url));
const tauri = join(here, "..", "..", "desktop", "src-tauri");
const root = await mkdtemp(join(temp, "amemo-probe-"));
await mkdir(report, { recursive: true });
// the first step «Ваша Pass Card» has no way out by Esc, and nothing is signed here: it counts as passed
await mkdir(join(root, "state"));
await writeFile(join(root, "state", "pass-card.json"), '{"card": 999}\n');

const SERVICE = "http://127.0.0.1:8767/ui/";
const STAGE = `${SERVICE}probe-stage`;
const HANDS = 19180;
const STARTS = 4; // the first one and three more after a question that broke the program
const DEADLINE = Date.now() + 40 * 60_000;
const MAIN = [0, 0, 1000, 700]; // the screen of the runner is 1024 × 768
const SECOND = [200, 200, 480, 360]; // as probe.rs makes it
const BLOCK = 0xff00ff; // the ground of the left 240 px of the stage; the same number in RGB and in BGR
const REST = [60, 200]; // on that ground, away from the link

const KEY_NAMES =
  "Ctrl+T Ctrl+Shift+T Ctrl+Tab Ctrl+Shift+Tab Ctrl+1 Ctrl+2 Ctrl+3 Ctrl+4 Ctrl+5 Ctrl+6 Ctrl+7 Ctrl+8 " +
  "Ctrl+9 Ctrl+K Ctrl+Comma Ctrl+Plus Ctrl+Minus Ctrl+0 Ctrl+PageUp Ctrl+PageDown PageUp PageDown " +
  "Alt+Left Alt+Right F5 Ctrl+W F10 F12 Ctrl+P";
const KEYS = KEY_NAMES.split(" ");
// E first: W would close Notepad if the shortcut did not come
const SHORTCUTS = "Ctrl+Shift+E Ctrl+Shift+W Ctrl+Shift+R Super+Alt+Q Super+Alt+S Super+Alt+A".split(" ");
const CODES = {
  Ctrl: 17,
  Shift: 16,
  Alt: 18,
  Tab: 9,
  Escape: 27,
  PageUp: 33,
  PageDown: 34,
  Left: 37,
  Right: 39,
  F5: 116,
  F9: 120,
  F10: 121,
  F12: 123,
  Plus: 187,
  Comma: 188,
  Minus: 189,
};

// The page of the questions: nothing of amemo listens on it. It tells every press by the console, which
// arrives even when the press loads the page anew.
const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>amemo probe</title>
<style>body{margin:0;height:4000px}b{position:fixed;left:0;top:0;width:240px;height:100%;background:#f0f}
a{position:fixed;left:20px;top:20px;width:100px;height:30px;background:#ff0}</style>
<b></b><a href="/ui/probe-inner">inner</a>
<script>
window.hold = false;
for (const type of ["keydown", "mousedown", "mouseup", "click", "auxclick", "beforeprint"])
  addEventListener(type, (e) => {
    const own = !["Control", "Shift", "Alt", "Meta"].includes(e.key);
    console.debug("amemo-probe " + JSON.stringify({ type, code: e.code, button: e.button, own }));
    if (window.hold && own) e.preventDefault();
  }, { capture: true, passive: false });
</script></html>`;

const rows = [];
const machine = { Windows: `${version()} ${release()}` };
const known = new Set(); // windows that stood there before the questions, and our own
let hands;
let live = null; // the running program
let starts = 0;
let notepad = null;
let steps = 0;

const reason = (error) => String(error?.message ?? error).split("\n")[0];

function limit(work, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer in ${ms / 1000} s`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const tell = (page, work, value) => limit(page.evaluate(work, value), 5000, "the page");

/** One line there, one line of JSON back: the hands and the helper in the program speak alike. */
async function talk(port, ms, who) {
  const end = Date.now() + ms;
  let socket = null;
  while (!socket) {
    socket = await new Promise((resolve) => {
      const attempt = connect(port, "127.0.0.1");
      attempt.once("connect", () => resolve(attempt));
      attempt.once("error", () => resolve(null));
    });
    if (socket) break;
    if (Date.now() > end) throw new Error(`${who} did not start`);
    await sleep(500);
  }
  const waiting = [];
  let gone = false;
  socket.on("error", () => {});
  socket.on("close", () => {
    gone = true;
    for (const answer of waiting.splice(0)) answer('{"error":"gone"}');
  });
  const lines = createInterface({ input: socket });
  lines.on("line", (line) => waiting.shift()?.(line));
  lines.on("error", () => {}); // the end of the other program comes here too: «close» of the socket tells it
  const ask = (...words) => {
    const answer = new Promise((resolve, reject) => {
      if (gone) throw new Error("gone");
      waiting.push((line) => {
        const { ok, error } = JSON.parse(line);
        if (error === undefined) resolve(ok);
        else reject(new Error(`${who}, ${words[0]}: ${error}`));
      });
      socket.write(`${words.join(" ")}\n`);
    });
    return limit(answer, 30_000, `${who}, ${words[0]}`);
  };
  return { ask };
}

function chord(name) {
  const codes = name.split("+").map((key) => CODES[key] ?? key.charCodeAt(0));
  return hands.ask("keys", codes.join(","));
}

/** Place on the page → place on the screen, in pixels. */
async function onScreen({ page, hwnd }, [x, y]) {
  const box = await hands.ask("rect", hwnd);
  const zoom = await tell(page, () => devicePixelRatio);
  return [Math.round(box.x + x * zoom), Math.round(box.y + y * zoom)];
}

async function press(target, place, button = "left", times = 1, held = 0) {
  const spot = await onScreen(target, place);
  await hands.ask("click", ...spot, button, times, held);
}

/** What the shell wrote beside its exe: it tells there that an address went to the browser. */
const shellLog = () => readFile(join(dirname(exe), "logs", "app.log"), "utf8").catch(() => "");

// ---------------------------------------------------------------------------------------------- the program

async function start() {
  const port = 19181 + starts++;
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      AMEMO_STATE: join(root, "state"),
      AMEMO_PROBE_PORT: String(port + 100),
      WEBVIEW2_USER_DATA_FOLDER: join(root, `profile-${port}`),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
    },
    stdio: "ignore",
  });
  child.on("error", () => {});
  const cdp = `http://127.0.0.1:${port}`;
  const end = Date.now() + 90_000;
  let about = null;
  while (!about) {
    if (child.pid === undefined || child.exitCode !== null) throw new Error("the program ended at once");
    if (Date.now() > end) throw new Error("no WebView2 in 90 s");
    const response = await fetch(`${cdp}/json/version`).catch(() => null);
    if (response?.ok) about = await response.json();
    else await sleep(500);
  }
  machine.WebView2 = about.Browser;
  const browser = await chromium.connectOverCDP(cdp);
  const ctx = browser.contexts()[0];
  const page = ctx.pages()[0] ?? (await ctx.waitForEvent("page", { timeout: 30_000 }));
  const trail = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) trail.push(frame.url());
  });
  let served = true;
  try {
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:8767\/ui\//, { timeout: 150_000 });
  } catch {
    served = false; // the keys can be asked all the same: the stage needs no service
  }
  return { child, cdp, port, browser, page, trail, served, broken: false };
}

async function stop() {
  if (!live) return;
  const { child } = live;
  live = null;
  try {
    if (child.exitCode === null) execFileSync(exe, ["--quit"], { timeout: 90_000, windowsHide: true });
  } catch (error) {
    console.error(`--quit: ${reason(error)}`);
  }
  for (let i = 0; i < 60 && child.exitCode === null; i++) await sleep(500);
  if (child.exitCode === null) child.kill();
}

/** The running program; after a question that broke it, a new one. */
async function program() {
  const dead = !live || live.child.exitCode !== null || live.page.isClosed();
  if (!dead && (!live.broken || starts >= STARTS)) return live;
  if (starts >= STARTS) throw new Error("the program did not come back");
  await stop();
  live = await start();
  return live;
}

async function ownWindow(now) {
  if (now.hwnd) return now.hwnd;
  const own = mainWindow(await hands.ask("windows"), now.child.pid);
  if (!own) throw new Error("the window of amemo is not on the screen");
  known.add(own.hwnd);
  now.hwnd = own.hwnd;
  return own.hwnd;
}

/** A page with the stage on it, and what it saw of the presses. */
async function aim(page, hwnd, box) {
  const target = { page, hwnd, box, seen: [], zoom: 1 };
  page.on("console", (message) => {
    const text = message.text();
    if (text.startsWith("amemo-probe ")) target.seen.push(JSON.parse(text.slice(12)));
  });
  await page.route(/\/ui\/probe-/, (route) => route.fulfill({ contentType: "text/html", body: PAGE }));
  await page.goto(STAGE, { timeout: 15_000 });
  target.zoom = await tell(page, () => devicePixelRatio);
  return target;
}

async function main() {
  const now = await program();
  now.main ??= ownWindow(now).then((hwnd) => aim(now.page, hwnd, MAIN));
  try {
    return await now.main;
  } catch (error) {
    now.broken = true;
    throw error;
  }
}

async function helper() {
  const now = await program();
  now.helper ??= talk(now.port + 100, 15_000, "the helper in the program");
  return now.helper;
}

async function memory() {
  await sleep(5000); // the page is loaded and quiet
  return hands.ask("memory");
}

/** A window the helper makes, still hidden, with the stage on its page. */
async function made(now, ...words) {
  const { hwnd } = await (await helper()).ask("make", ...words);
  known.add(hwnd);
  // a connection of its own sees every page that is there; the first one may not have heard of the new page
  const browser = await chromium.connectOverCDP(now.cdp);
  const ctx = browser.contexts()[0];
  let page;
  for (let i = 0; i < 30 && !page; i++) {
    page = ctx.pages().find((p) => p.url() === "about:blank");
    if (!page) await sleep(500);
  }
  if (!page) throw new Error("the page of the second window is not on the debug port");
  return aim(page, hwnd, SECOND);
}

async function makeSecond(now) {
  now.memory = { before: await memory() };
  const target = await made(now);
  now.memory.empty = await memory();
  return target;
}

async function second() {
  await main();
  live.second ??= makeSecond(live);
  return live.second;
}

// ------------------------------------------------------------------------------------ keys and mouse buttons

/** A quiet stage with the keyboard in it: foreign windows shut, ours in its place, a trial key heard. */
async function settle(target) {
  const { page, hwnd, box } = target;
  if (page.isClosed()) throw new Error("the page is gone");
  const foreign = strangers(await hands.ask("windows"), known, live?.child.pid);
  for (const w of foreign) await hands.ask("shut", w.hwnd);
  if (foreign.length) await sleep(1500);
  for (let round = 0; round < 3; round++) {
    await hands.ask("place", hwnd, ...box);
    if (round || !page.url().startsWith(STAGE)) await page.goto(STAGE, { timeout: 15_000 }).catch(() => {});
    await hands.ask("focus", hwnd);
    await press(target, REST).catch(() => {});
    const heard = await tell(page, () => {
      window.hold = false;
      return true;
    }).catch(() => false);
    target.seen.length = 0;
    await hands.ask("keys", CODES.F9);
    await sleep(300);
    if (heard && target.seen.some((e) => e.code === "F9")) {
      if ((await tell(page, () => devicePixelRatio)) !== target.zoom) await chord("Ctrl+0");
      return;
    }
    await chord("Escape"); // a menu or the print window may have the keyboard
    await sleep(300);
  }
  if (live) live.broken = true;
  throw new Error("real keys do not reach the page");
}

/** What must stand on the page before the press, or the program's own action could not be seen. */
async function prepare({ page }, name) {
  if (/left|right|back|forward/i.test(name)) {
    await tell(page, (step) => history.pushState(null, "", `?${step}`), ++steps);
    await tell(page, (step) => history.pushState(null, "", `?${step}`), ++steps);
  }
  if (/right|forward/i.test(name)) await tell(page, () => history.back());
  if (name.endsWith("PageUp")) await tell(page, () => scrollTo(0, 1500));
  if (name.endsWith("PageDown")) await tell(page, () => scrollTo(0, 0));
  if (name === "Ctrl+0") await chord("Ctrl+Plus");
  await sleep(300);
}

async function look({ page, hwnd }) {
  const inside = () => ({ loaded: performance.timeOrigin, zoom: devicePixelRatio, top: Math.round(scrollY) });
  return {
    closed: page.isClosed(),
    inside: await tell(page, inside).catch(() => null),
    url: page.url(),
    windows: await hands.ask("windows"),
    own: await hands.ask("window", hwnd),
    front: await hands.ask("front"),
    log: await shellLog(),
  };
}

function moved(before, after) {
  if (after.closed) return "the page was closed";
  if (!after.inside || !before.inside) return "the page does not answer";
  if (after.url !== before.url) {
    const to = new URL(after.url);
    const same = to.pathname === new URL(before.url).pathname;
    return same ? "a step in the history of the page" : `went to ${to.host}${to.pathname}`;
  }
  return after.inside.loaded === before.inside.loaded ? "" : "the page was loaded anew";
}

function changes(before, after, events) {
  const found = [moved(before, after)];
  const [was, is] = [before.inside, after.inside];
  if (was && is && was.zoom !== is.zoom) found.push(`zoom ${was.zoom} → ${is.zoom}`);
  if (was && is && was.top !== is.top) found.push(`scrolled ${was.top} → ${is.top}`);
  if (events.some((e) => e.type === "beforeprint")) found.push("the print window");
  for (const w of after.windows) {
    if (before.windows.some((old) => old.hwnd === w.hwnd)) continue;
    found.push(`a new window of ${w.program}: ${w.title || w.class}`);
  }
  if (before.own.visible && !after.own.visible) found.push("the window went away");
  if (!before.own.zoomed && after.own.zoomed) found.push("the window fills the screen");
  if (!before.own.iconic && after.own.iconic) found.push("the window was minimized");
  if (after.front.menu) found.push("the menu of the window took the keyboard");
  const front = after.front.program || "nobody";
  if (after.front.hwnd !== before.front.hwnd) found.push(`${front} came to the front`);
  const written = after.log.slice(before.log.length);
  if (written.includes("ссылка в браузер")) found.push("the shell sent the address to the browser");
  if (written.includes("новое окно отклонено")) found.push("the shell refused a new window");
  return found.filter(Boolean).join("; ") || "nothing";
}

async function once(target, name, act, hold) {
  await settle(target);
  await prepare(target, name);
  const before = await look(target);
  await tell(
    target.page,
    (value) => {
      window.hold = value;
    },
    hold,
  );
  target.seen.length = 0;
  await act();
  await sleep(1200);
  const events = [...target.seen];
  const seen = changes(before, await look(target), events);
  // the window of the browser comes later and must not stand in the next answer
  if (seen.includes("browser")) await sleep(6000);
  return { seen, reached: events.some((e) => e.own && e.type !== "beforeprint"), events };
}

/** One press left alone and one held by preventDefault. */
async function twice(name, act) {
  const target = await main();
  const alone = await once(target, name, () => act(target), false);
  const held = await once(target, name, () => act(target), true);
  const reached = alone.reached || held.reached;
  const answer = `${reached ? "reaches the page" : "does NOT reach the page"}; left alone: ${alone.seen}`;
  return { answer: `${answer}; with preventDefault: ${held.seen}`, reached, alone, held };
}

// -------------------------------------------------------------------------------- the page of amemo as it is

/** The page of the service, before the stage replaces it; the window of the first launch is closed. */
async function today() {
  const now = await program();
  if (!now.served) throw new Error("the service did not answer");
  const hwnd = await ownWindow(now);
  if (!now.greeted) {
    now.greeted = true;
    const first = now.page.getByRole("dialog").first();
    const shown = await first
      .waitFor({ timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (shown) {
      await now.page.keyboard.press("Escape");
      await first.waitFor({ state: "hidden", timeout: 10_000 });
    }
  }
  await hands.ask("place", hwnd, ...MAIN);
  await hands.ask("focus", hwnd);
  await sleep(500);
  return { ...now, hwnd };
}

async function doublePressOnHead() {
  const now = await today();
  const place = await tell(now.page, () => {
    const head = document.querySelector("header[data-tauri-drag-region]");
    if (!head) return null;
    const box = head.getBoundingClientRect();
    const y = box.top + box.height / 2;
    for (let x = box.left + 8; x < box.right - 8; x += 8) {
      if (document.elementFromPoint(x, y) === head) return [x, y];
    }
    return null;
  });
  if (!place) throw new Error("no empty place in the head");
  const before = await hands.ask("rect", now.hwnd);
  await press(now, place, "left", 2);
  await sleep(1500);
  const { zoomed } = await hands.ask("window", now.hwnd);
  const after = await hands.ask("rect", now.hwnd);
  await hands.ask("place", now.hwnd, ...MAIN);
  return { answer: zoomed ? "yes" : "no, the window stays as it is", before, after };
}

async function backFromTheFirstPage(act) {
  const now = await today();
  if (!now.page.url().startsWith(SERVICE)) await now.page.goto(SERVICE, { timeout: 15_000 });
  await sleep(1000);
  const field = await now.page.locator("textarea[data-home-input]").boundingBox({ timeout: 10_000 });
  if (!field) throw new Error("the page of amemo is not there");
  const place = [field.x + 10, field.y + 10];
  await press(now, place);
  now.trail.length = 0;
  await act(now, place);
  await sleep(4000);
  const trail = [...now.trail];
  const left = trail.some((url) => url.includes("setup.html"));
  const home = now.page.url().startsWith(SERVICE);
  let answer = "no, amemo stays";
  if (left) answer = `yes, the start page comes${home ? "; it leads back to amemo by itself" : " and stays"}`;
  else if (trail.length) answer = `amemo stays, but the page moves: ${trail.join(", ")}`;
  return { answer, trail };
}

// -------------------------------------------------------------------------------------- the second window

async function openNotepad() {
  if (notepad && !(await hands.ask("window", notepad.hwnd)).visible) notepad = null;
  if (!notepad) {
    spawn("notepad.exe", [], { stdio: "ignore" }).on("error", () => {});
    for (let i = 0; i < 30 && !notepad; i++) {
      await sleep(500);
      notepad = (await hands.ask("windows")).find((w) => w.class === "Notepad") ?? null;
    }
    if (!notepad) throw new Error("Notepad did not open");
    known.add(notepad.hwnd);
  }
  await hands.ask("place", notepad.hwnd, ...MAIN);
  if (!(await hands.ask("focus", notepad.hwnd))) throw new Error("Notepad does not come to the front");
}

/** Notepad in front and the second window whole, shown over it or still hidden. */
async function overNotepad(shown = true) {
  const target = await second();
  const own = await helper();
  if (!target.page.url().startsWith(STAGE)) await target.page.goto(STAGE, { timeout: 15_000 });
  await own.ask("region");
  await own.ask("through", "off");
  await own.ask("hide");
  await openNotepad();
  if (shown) await own.ask("show");
  await sleep(700);
  return { target, own };
}

const whose = (target, w) => (w.hwnd === target.hwnd ? "the second window" : w.program || "nobody");

async function memoryOfWindow() {
  const target = await second();
  const { before, empty } = live.memory;
  const say = (m) => `${m.mb} MB in ${m.processes} processes`;
  let answer = `before ${say(before)}; with a second window and an empty page ${say(empty)}`;
  if (!live.served) return { answer, before, empty };
  await target.page.goto(SERVICE, { timeout: 30_000 });
  const full = await memory();
  await target.page.goto(STAGE, { timeout: 15_000 });
  answer += `; with the whole of amemo in it ${say(full)}`;
  return { answer, before, empty, full };
}

async function firstFrame() {
  const { target, own } = await overNotepad(false);
  const spot = await onScreen(target, REST);
  const times = [];
  let hidden = "";
  for (let i = 0; i < 4; i++) {
    await own.ask("hide");
    await sleep(1000);
    hidden = await tell(target.page, () => document.visibilityState);
    const frame = hands.ask("wait-pixel", ...spot, BLOCK, 4000);
    await sleep(200);
    const { at } = await own.ask("show");
    const seen = await frame;
    times.push(seen === null ? null : Math.round(seen - at));
  }
  const words = times.map((ms) => (ms === null ? "not seen in 4 s" : `${ms} ms`));
  return { answer: `${words.join(", ")}; the hidden page calls itself ${hidden}`, times, hidden };
}

async function transparentPart() {
  const { target } = await overNotepad();
  const spot = await onScreen(target, [400, 200]);
  const under = await hands.ask("under", ...spot);
  return { answer: `the point belongs to ${whose(target, under)}`, under };
}

/** Region = the left half of the coloured block; the asked place is the right half of it. */
async function cut() {
  const { target, own } = await overNotepad();
  const inside = await onScreen(target, REST);
  const beside = await onScreen(target, [200, 200]);
  const measure = async () => ({
    inside: await hands.ask("pixel", ...inside),
    beside: await hands.ask("pixel", ...beside),
    owner: whose(target, await hands.ask("under", ...beside)),
  });
  const before = await measure();
  await own.ask("region", 0, 0, Math.round(120 * target.zoom), Math.round(360 * target.zoom));
  await sleep(700);
  const after = await measure();
  await press(target, [200, 200]);
  await sleep(500);
  const front = whose(target, await hands.ask("front"));
  await own.ask("region");
  return { before, after, front };
}

async function besideRegion() {
  const seen = await cut();
  const answer = `the point belongs to ${seen.after.owner} (without a region: ${seen.before.owner})`;
  return { answer: `${answer}; after a press there ${seen.front} is in front`, ...seen };
}

async function drawnOutside() {
  const { before, after } = await cut();
  if (before.beside !== "#ff00ff") throw new Error(`the window is not seen whole at first: ${before.beside}`);
  const word = after.beside === before.beside ? "NO, still drawn" : "yes, undrawn";
  return { answer: `${word}: ${before.beside} → ${after.beside}; inside ${after.inside}`, before, after };
}

async function clicksThrough() {
  const { target, own } = await overNotepad();
  const spot = await onScreen(target, REST);
  const trial = async () => {
    target.seen.length = 0;
    const under = whose(target, await hands.ask("under", ...spot));
    await press(target, REST);
    await sleep(500);
    const front = whose(target, await hands.ask("front"));
    return { under, front, page: target.seen.some((e) => e.type === "mousedown") };
  };
  await own.ask("through", "on");
  await sleep(300);
  const on = await trial();
  await own.ask("through", "off");
  await sleep(300);
  const off = await trial();
  const sees = (t) => (t.page ? "the page sees the press" : "the page does not see the press");
  const say = (t) => `the point belongs to ${t.under}, ${sees(t)}, ${t.front} is in front`;
  const passes = !on.page && on.front !== "the second window";
  return { answer: `${passes ? "yes" : "NO"}: ${say(on)}; switched off again: ${say(off)}`, on, off };
}

// --------------------------------------------------------------------------------------- global shortcuts

async function registers() {
  const own = await helper();
  await own.ask("drop");
  const tried = await own.ask("keys", ...SHORTCUTS);
  await own.ask("drop");
  const answer = tried.map(({ keys, error }) => `${keys}: ${error ? `no (${error})` : "yes"}`);
  return { answer: answer.join("; ").replaceAll("Super", "Win"), tried };
}

/** The way of the design: Notepad in front, a real press, the handler shows the window with the keyboard. */
async function openByShortcut() {
  const { target, own } = await overNotepad(false);
  await own.ask("drop");
  let name = "";
  for (const keys of SHORTCUTS.slice(0, 3)) {
    const [{ error }] = await own.ask("keys", keys);
    if (error) continue;
    name = keys;
    break;
  }
  if (!name) throw new Error("none of Ctrl+Shift+E, W, R registers");
  await own.ask("opens", "on");
  await own.ask("pressed");
  await chord(name);
  await sleep(1500);
  const presses = await own.ask("pressed");
  await own.ask("drop");
  return { target, own, name, presses };
}

async function firesOverNotepad() {
  const { target, name, presses } = await openByShortcut();
  if (!presses.length) return { answer: `NO, ${name} was pressed and nothing came`, name };
  const front = whose(target, await hands.ask("front"));
  target.seen.length = 0;
  await chord("Q");
  await sleep(400);
  const typed = target.seen.some((e) => e.type === "keydown");
  const over = presses[0].front === notepad.hwnd ? "Notepad" : "another window";
  const opened = `the window it opens is ${front === "the second window" ? "" : "NOT "}in front`;
  const letter = `${typed ? "gets" : "does NOT get"} the next letter`;
  const answer = `yes, ${name} came ${presses.length} time(s) with ${over} in front; ${opened} and ${letter}`;
  return { answer, name, presses, front, typed };
}

async function keyboardComesBack() {
  const { target, own, presses } = await openByShortcut();
  if (!presses.length) {
    await openNotepad();
    await own.ask("show");
    await sleep(700);
  }
  const before = await hands.ask("text", notepad.hwnd);
  const { left, returned } = await own.ask("hide");
  await sleep(700);
  const front = whose(target, await hands.ask("front"));
  for (const letter of "AMEMO") await chord(letter);
  await sleep(500);
  const after = await hands.ask("text", notepad.hwnd);
  const typed = after !== before && after.toLowerCase().includes("amemo");
  const asked = `SetForegroundWindow says ${returned ? "yes" : "no"}, ${front} is in front`;
  const letters = typed ? "yes, letters typed then stand in it" : "NO, letters typed then do not stand in it";
  const alone = `Windows had ${left === notepad.hwnd ? "" : "NOT "}put it in front by itself before that`;
  return { answer: `${letters}; ${asked}; ${alone}`, returned, left, front, before, after };
}

// ------------------------------------------------------------------------------------ browserAcceleratorKeys

/** Every key once, left alone: what came, or why it was not asked. */
async function everyKey(target) {
  const found = {};
  for (const name of KEYS) {
    try {
      if (Date.now() > DEADLINE) throw new Error("no time was left");
      found[name] = await once(target, name, () => chord(name), false);
    } catch (error) {
      found[name] = { missed: reason(error) };
    }
  }
  return found;
}

/** The product is only read. The helper makes one window twice, with the setting off and with it on, and both
 *  get the same keys: nothing else differs between them. */
async function acceleratorSetting() {
  const config = JSON.parse(await readFile(join(tauri, "tauri.conf.json"), "utf8"));
  const set = config.app.windows[0].browserAcceleratorKeys ?? null;
  const first = await second();
  const own = await helper();
  await own.ask("region");
  await own.ask("through", "off");
  await own.ask("show");
  const off = await everyKey(first);
  await own.ask("hide").catch(() => {});
  // a key may have broken the program: the twin then stands in a new one, with a helper of its own
  const twin = await made(await program(), "twin");
  await (await helper()).ask("show", "twin");
  const on = await everyKey(twin);
  const plain = (one) => `${one.reached} ${one.seen}`.replace(/\d+/g, "0");
  const say = (one) => `${one.seen}${one.reached ? "" : ", does NOT reach the page"}`;
  const differ = [];
  const missed = [];
  let same = 0;
  for (const name of KEYS) {
    const why = on[name].missed ?? off[name].missed;
    if (why !== undefined) missed.push(`${name} (${why})`);
    else if (plain(on[name]) === plain(off[name])) same++;
    else differ.push(`${name}: on ${say(on[name])}, off ${say(off[name])}`);
  }
  if (!same && !differ.length) throw new Error(missed[0]);
  let answer = `today ${set ?? "not set, so on"}; one window with it on and off: ${same} keys the same`;
  answer += differ.length ? `, other: ${differ.join("; ")}` : ", none other";
  if (missed.length) answer += `; not asked: ${missed.join(", ")}`;
  return { answer, set, same, differ, missed, on, off };
}

// ----------------------------------------------------------------------------------------------- the table

/** A question for a person at a real computer: it stands in the table, so nobody takes it for answered. */
const cannot = (why) => () => {
  throw new Error(why);
};
const onLink = (button, held) => (target) => press(target, [60, 35], button, 1, held);
const onHead = "Does a double press on the empty head enlarge the window";
const altLeft = "Does Alt+Left on the first page leave amemo for the start page";
const sideBack = "Does the side button «back» there do the same";
const questions = [
  ["amemo today", onHead, doublePressOnHead],
  ["amemo today", altLeft, () => backFromTheFirstPage(() => chord("Alt+Left"))],
  ["amemo today", sideBack, () => backFromTheFirstPage((now, place) => press(now, place, "back"))],
  ...KEYS.map((name) => ["key", name, () => twice(name, () => chord(name))]),
  ["mouse", "Side button back", () => twice("back", (t) => press(t, REST, "back"))],
  ["mouse", "Side button forward", () => twice("forward", (t) => press(t, REST, "forward"))],
  ["mouse", "Middle press on an inner link", () => twice("link", onLink("middle"))],
  ["mouse", "Shift press on an inner link", () => twice("link", onLink("left", CODES.Shift))],
  ["mouse", "Ctrl press on an inner link", () => twice("link", onLink("left", CODES.Ctrl))],
  ["second window", "Working set of all msedgewebview2.exe", memoryOfWindow],
  ["second window", "From show() to the first frame on the screen, four times", firstFrame],
  ["second window", "Whose is a point of its transparent part, without a region", transparentPart],
  ["second window", "Is a point beside SetWindowRgn given to the window below", besideRegion],
  ["second window", "Are pixels outside the region undrawn", drawnOutside],
  ["second window", "Do clicks pass with set_ignore_cursor_events(true)", clicksThrough],
  ["shortcuts", "Which register on this Windows", registers],
  ["shortcuts", "Does one fire while Notepad is in front", firesOverNotepad],
  ["shortcuts", "Does the keyboard come back to Notepad after hiding", keyboardComesBack],
  ["setting", "Does browserAcceleratorKeys change the answers of the keys", acceleratorSetting],
  ["by a person", "Several screens, 125 and 150 %", cannot("the runner has one screen at 100 %")],
  ["by a person", "Does Ctrl+Shift also switch the layout", cannot("the runner has one keyboard layout")],
  ["by a person", "Over a game in full screen", cannot("the runner has no graphics card")],
  ["by a person", "Microphone: whose question, how soon", cannot("the runner has no microphone")],
];

const cell = (text) => String(text).replaceAll("|", "\\|");

/** Written anew after every question: a run that is cut leaves what it has. */
async function save() {
  await writeFile(join(report, "webview-probe.json"), JSON.stringify({ machine, rows }, null, 2));
  if (!summary) return;
  const about = Object.keys(machine).map((name) => `${name} ${machine[name]}`);
  const lines = rows.map((row) => `| ${cell(row.part)} | ${cell(row.question)} | ${cell(row.answer)} |`);
  const head = `## WebView2 probe\n\n${about.join(", ")}\n\n| Part | Question | Answer |\n|---|---|---|\n`;
  await writeFile(summary, `${head}${lines.join("\n")}\n`);
}

async function versions() {
  const lock = await readFile(join(tauri, "Cargo.lock"), "utf8").catch(() => "");
  for (const name of ["tauri", "wry", "tao", "tauri-plugin-global-shortcut", "global-hotkey"]) {
    const found = lock.match(new RegExp(`name = "${name}"\\r?\\nversion = "([^"]+)"`));
    if (found) machine[name] = found[1];
  }
}

process.on("unhandledRejection", (error) => console.error(`late: ${reason(error)}`));
await versions();
const source = join(here, "webview-hands.cs").replaceAll("'", "''");
const serve = `Add-Type -IgnoreWarnings -Path '${source}'; [Hands]::Serve(${HANDS})`;
const shell = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", serve], {
  stdio: ["ignore", "inherit", "inherit"],
  windowsHide: true,
});
shell.on("error", () => {});
let trouble = "";
try {
  hands = await talk(HANDS, 90_000, "the hands (webview-hands.cs)");
  for (const w of await hands.ask("windows")) known.add(w.hwnd);
} catch (error) {
  trouble = reason(error);
}

let started = true;
try {
  live = await start();
} catch (error) {
  started = false;
  trouble = `the program did not start: ${reason(error)}`;
  console.error(trouble);
}

for (const [part, question, work] of questions) {
  let row;
  try {
    if (trouble) throw new Error(trouble);
    if (Date.now() > DEADLINE) throw new Error("no time was left");
    row = await work();
  } catch (error) {
    row = { answer: `not asked: ${reason(error)}` };
  }
  rows.push({ part, question, ...row });
  console.log(`${part} | ${question} | ${row.answer}`);
  await save();
}

await stop().catch((error) => console.error(reason(error)));
shell.kill();
process.exit(started ? 0 : 1);
