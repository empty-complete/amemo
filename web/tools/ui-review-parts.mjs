// The scenes of tools/ui-review.mjs in parts that run at the same time, each on its own copy of the base with its
// own service (.github/workflows/ui-review.yml makes the copies and starts the services), then joined into one
// folder: the pictures and the JSON files are the ones a single run writes.
// Run from web/: node tools/ui-review-parts.mjs <light|dark> <desktop|phone> <folder> <service 1> [service 2 …]
// REVIEW_ONLY="193-versions 20" runs only the scenes whose names begin with one of these words, with the scenes they
// stand together with.
//
// A part is a run of scenes in their order in ui-review.mjs, so a scene still sees what the scenes before it in its
// part did to the base; the scenes that depend on an earlier scene (TOGETHER) stay in one part. The scenes that
// measure time or frames (ALONE) run after the parts, by themselves, on the base of part 1. The job fails when a
// scene ran in no part or in two, when the loop of ui-review.mjs knew a scene the list did not name, when a picture of
// the report is missing, or when a PRELUDE scene is not a scene or did not run.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [theme, viewportName, out, ...bases] = process.argv.slice(2);
if (!out || !bases.length)
  throw new Error("node tools/ui-review-parts.mjs <theme> <viewport> <folder> <service 1> [service 2 …]");
const script = join(dirname(fileURLToPath(import.meta.url)), "ui-review.mjs");
const work = mkdtempSync(join(tmpdir(), "ui-review-parts-"));

/** Scenes that measure time or frames: effects (dictation, save wave, Catalyst thinking) and crystal states. */
const ALONE = (name) => name.includes("-fx-") || name === "70-crystal-states";
/** Runs of scenes, first to last in the order of ui-review.mjs, that change the base or the script's state for the
 * scenes after them: a part never begins or ends inside one. */
const TOGETHER = [
  // crystals: ensureCrystals makes them, settings, move and migration change them
  ["30-crystal-search", "36-crystal-migration"],
  // the sample record and the result of its merge
  ["46-record-merge", "47-merged-bar"],
  // deviations and the team work records (teamWorkRecords makes them once)
  ["63-deviation-empty", "68-decision-page"],
  // the profile name (changed and put back), a bundle import, a second migration, projects
  ["70-profile-name", "72-migration-folder-dialog"],
  // the person's key: made by the card of scene 00, saved with a password in 81, its words shown by that password in 82
  ["80-key-profile", "83-key-enter"],
];
/** Scenes whose changes to the base the later scenes show: the first start (the signed Pass Card with the name and the
 * key of the sample's person, the step of the apps), the crystals of the sample (ensureCrystals moves records into
 * them; 45-crystal and others only read them), the Obsidian vault moved into «Заметки Obsidian» (74-migration-again
 * moves the same vault into it again). A part, or the scenes run alone, that begin after one of these first run it on
 * their base into a folder whose pictures are thrown away; its failures are kept. */
const PRELUDE = ["00-first-launch", "30-crystal-search", "36-crystal-migration"];
/** Seconds of a scene on CI (light, desktop); a scene not listed counts as DEFAULT. Only the sizes of the parts
 * depend on them. */
const SECONDS = {
  "107-people-connect-card": 8,
  "99-about-link": 6,
  "108-person-card": 7,
  "109-team-outside-cards": 7,
  "115-access-closed": 14,
  "116-typed-text": 32,
  "117-typed-cloud": 14,
  "118-owner-hand-over": 11,
  "119-rights-crystals": 13,
  "119-rights-agents": 5,
  "120-rights-many": 5,
  "121-rights-notice": 4,
  "00-first-launch": 14,
  "01-capture-empty": 3,
  "02-capture-typing": 10,
  "02-field-home": 3,
  "02-field-quick": 3,
  "02-field-panel": 3,
  "03-quick-suggestions": 12,
  "04-map": 6,
  "06-map-filters": 5,
  "06b-map-filters-tags": 6,
  "07b-map-card": 12,
  "07c-map-3d": 10,
  "07-map-fullscreen": 7,
  "09-record-note": 6,
  "10-nav-tree": 7,
  "11-nav-rail": 4,
  "12-settings": 50,
  "13-base": 5,
  "14-keeper-chat": 5,
  "16-author-scope": 14,
  "18-join": 6,
  "18-signin-drafts": 3,
  "30-crystal-search": 6,
  "31-crystal-records-home": 13,
  "31b-records-states": 21,
  "31c-update-reload": 9,
  "32-crystal-map": 8,
  "33-crystal-record": 4,
  "34-crystal-settings": 9,
  "35-crystal-move": 10,
  "36-crystal-migration-sources": 8,
  "36-crystal-migration": 11,
  "37-capture-button": 4,
  "38-author-mark": 4,
  "41-news-file": 10,
  "45-crystal": 24,
  "70-crystal-states": 22,
  "40-team-connect": 12,
  "41-team-states": 10,
  "42-team-leave": 6,
  "43-team-records": 21,
  "44-team-publish": 5,
  "46-team-section": 7,
  "47-team-member": 6,
  "48-team-server": 6,
  "40-status-bar": 40,
  "41-projects": 6,
  "39-drafts": 13,
  "40-library-crystals": 7,
  "45-news-values": 4,
  "46-record-merge": 5,
  "47-merged-bar": 4,
  "49-news-access": 3,
  "49-news-known": 3,
  "50-tag-settings": 15,
  "48-capture-same-name": 4,
  "50-news-record": 4,
  "51-catalyst-duplicates": 5,
  "53-documents-settings": 10,
  "48-editor-mention": 3,
  "41-fx-dictation-all": 9,
  "42-fx-save-all": 4,
  "43-fx-catalyst-all": 6,
  "41-fx-dictation-calm": 9,
  "41-fx-dictation-off": 9,
  "42-fx-save-off": 4,
  "43-fx-catalyst-off": 6,
  "71-catalyst-research": 8,
  "74-catalyst-revision": 6,
  "78-ontology-wizard": 5,
  "79-catalyst-question": 72,
  "210-talk-empty": 6,
  "211-talk-usual": 15,
  "212-talk-answer": 13,
  "213-talk-not": 16,
  "214-talk-off": 8,
  "215-talk-note": 18,
  "216-talk-long": 11,
  "217-talk-files": 10,
  "218-talk-field": 14,
  "219-talk-widths": 13,
  "60-news-events": 22,
  "60-news-done": 6,
  "61-news-empty": 3,
  "62-news-offline": 3,
  "63-deviation-empty": 3,
  "64-deviation-error": 3,
  "65-deviation-filled": 3,
  "66-deviation-page": 5,
  "67-superseded-chain": 5,
  "68-question-closed": 5,
  "68-decision-page": 5,
  "69-kinds-admin": 6,
  "69-kinds-member": 5,
  "69-kinds-personal": 5,
  "70-profile-name": 9,
  "75-bundle-import-crystal": 6,
  "75-bundle-export": 6,
  "74-migration-again": 8,
  "73-projects-bind": 8,
  "72-migration-folder-dialog": 7,
  "41-fx-dictation-voice-silent": 5,
  "41-fx-dictation-voice-quiet": 4,
  "41-fx-dictation-voice-loud": 7,
  "apps-page": 16,
  "apps-search": 4,
  "apps-few-and-all": 10,
  "apps-many": 14,
  "apps-wsl": 13,
  "apps-connect-all-site": 5,
  "apps-asks": 15,
  "apps-asks-other": 7,
  "apps-waiting": 8,
  "apps-troubles": 11,
  "apps-no-list": 10,
  "apps-site": 36,
  "apps-site-other": 11,
  "apps-address": 12,
  "apps-crystals": 9,
  "apps-other": 20,
  "apps-other-net": 13,
  "apps-other-limit": 4,
  "apps-first": 5,
  "far-topic": 5,
  "far-search": 5,
  "server-leave": 6,
  "signin-refused": 3,
  "join-ways": 4,
  "about-ask-here": 5,
  "crystals-unfinished-and-asks": 6,
  "publish-there": 5,
  "keys-computers": 9,
  "keys-door-code": 5,
  "people-claim": 6,
  "find-empty": 14,
  "find-options": 14,
  "find-sections": 12,
  "frame-browser": 6,
  "frame-pages": 8,
  "frame-narrow": 6,
  "frame-one": 4,
  "63-versions-merge": 12,
  "113-together": 10,
  "116-typed-join": 16,
  "180-record-thing": 9,
  "181-record-thing-edit": 13,
  "182-record-empty": 5,
  "183-record-title": 5,
  "184-record-value": 11,
  "185-record-decision": 5,
  "186-record-deviation": 5,
  "187-record-method": 5,
  "188-record-signature": 6,
  "189-record-states": 16,
  "190-record-long": 7,
  "191-record-new": 7,
  "192-panel-names": 35,
  "193-versions-places": 45,
  "194-versions-forty": 35,
  "195-versions-taken-held": 18,
  "196-record-gone": 9,
  "197-line-far": 14,
  "198-line-ask": 18,
  "199-line-news": 20,
  "200-record-new-lost": 7,
  "catalyst-main": 16,
  "catalyst-main-signin": 16,
  "catalyst-main-limit": 26,
  "catalyst-key": 9,
  "catalyst-main-own": 24,
  "catalyst-own-model": 22,
  "catalyst-own-outside": 18,
  "catalyst-answers": 16,
  "catalyst-background": 26,
  "catalyst-background-waits": 25,
  "catalyst-log": 10,
  "catalyst-memory": 26,
  "catalyst-notes": 24,
  "catalyst-usage": 52,
  "catalyst-usage-offer": 18,
  "catalyst-more": 11,
  "catalyst-crystals": 10,
  "catalyst-team": 22,
  "catalyst-helper": 13,
  "catalyst-offline": 20,
  "shell-panel-offer": 14,
  "shell-cat-window": 7,
};
const DEFAULT = 8;

function run(args, env, label) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, ...env } });
    for (const [from, to] of [
      [child.stdout, process.stdout],
      [child.stderr, process.stderr],
    ]) {
      let rest = "";
      from.on("data", (chunk) => {
        const lines = (rest + chunk).split("\n");
        rest = lines.pop();
        for (const line of lines) to.write(`[${label}] ${line}\n`);
      });
      from.on("end", () => rest && to.write(`[${label}] ${rest}\n`));
    }
    child.on("close", (code) => resolve(code ?? 1));
  });
}

/** Cut the units (lists of scenes) into at most `count` runs in order, the longest run as short as it can be. */
function cut(units, count) {
  const weight = (unit) => unit.reduce((sum, name) => sum + (SECONDS[name] ?? DEFAULT), 0);
  const weights = units.map(weight);
  const split = (limit) => {
    const runs = [[]];
    let sum = 0;
    units.forEach((unit, i) => {
      if (sum + weights[i] > limit && runs.at(-1).length) {
        runs.push([]);
        sum = 0;
      }
      runs.at(-1).push(...unit);
      sum += weights[i];
    });
    return runs;
  };
  let low = Math.max(0, ...weights);
  let high = weights.reduce((a, b) => a + b, 0);
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (split(mid).length <= count) high = mid;
    else low = mid + 1;
  }
  return split(low).filter((r) => r.length);
}

// the scenes, in their order
const listFile = join(work, "scenes.json");
if ((await run([bases[0], theme, viewportName, join(work, "list")], { REVIEW_LIST: listFile }, "list")) !== 0)
  throw new Error("ui-review.mjs did not list its scenes");
const names = JSON.parse(readFileSync(listFile, "utf8"));

const words = (process.env.REVIEW_ONLY ?? "").split(/[\s,]+/).filter(Boolean);
const asked = (name) => !words.length || words.some((word) => name.startsWith(word));
for (const word of words)
  if (!names.some((name) => name.startsWith(word)))
    throw new Error(`REVIEW_ONLY: no scene begins with ${word}`);
const units = [];
const inParts = names.filter((name) => !ALONE(name));
for (let i = 0; i < inParts.length; ) {
  const group = TOGETHER.find(([first]) => first === inParts[i]);
  const end = group ? inParts.indexOf(group[1], i) : i;
  if (group && end < 0) throw new Error(`${group[0]} … ${group[1]}: the last scene is not after the first`);
  const unit = inParts.slice(i, end + 1);
  if (unit.some(asked)) units.push(unit);
  i = end + 1;
}
for (const [first, last] of TOGETHER)
  if (!names.includes(first) || !names.includes(last)) throw new Error(`no scene ${first} or ${last}`);
for (const name of PRELUDE) if (!names.includes(name)) throw new Error(`PRELUDE: no scene ${name}`);
const parts = cut(units, bases.length);
const alone = names.filter((name) => ALONE(name) && asked(name));
const chosen = [...units.flat(), ...alone];
for (const [i, p] of parts.entries())
  console.log(`part ${i + 1}: ${p.length} scenes, ${p[0]} … ${p.at(-1)}, ${bases[i]}`);
console.log(`alone after the parts: ${alone.length} scenes, ${bases[0]}`);

/** Run `scenes` on `base` into `folder`, after the PRELUDE scenes that come before them and the base has not seen. */
const preludes = [];
async function runPart(base, scenes, folder, label, seen = []) {
  const first = names.indexOf(scenes[0]);
  const prelude = PRELUDE.filter((p) => names.indexOf(p) < first && !scenes.includes(p) && !seen.includes(p));
  let code = 0;
  if (prelude.length) {
    console.log(`${label}: first ${prelude.join(", ")} (pictures not kept)`);
    const env = { REVIEW_SCENES: prelude.join(",") };
    const at = join(work, `prelude-${label.replace(/ /g, "-")}`);
    preludes.push({ label, folder: at, scenes: prelude });
    code = await run([base, theme, viewportName, at], env, `${label}, prelude`);
  }
  const env = { REVIEW_SCENES: scenes.join(",") };
  return Math.max(code, await run([base, theme, viewportName, folder], env, label));
}

const folders = parts.map((_, i) => ({ folder: join(work, `part-${i + 1}`), base: bases[i] }));
const codes = await Promise.all(
  parts.map((p, i) => runPart(bases[i], p, folders[i].folder, `part ${i + 1}`)),
);
if (alone.length) {
  folders.push({ folder: join(work, "alone"), base: bases[0] });
  codes.push(await runPart(bases[0], alone, folders.at(-1).folder, "alone", parts[0] ?? []));
}

// join the parts, in their order, into the folder of the job
mkdirSync(out, { recursive: true });
const read = (folder, file) =>
  existsSync(join(folder, file)) ? JSON.parse(readFileSync(join(folder, file), "utf8")) : null;
const write = (file, data) => writeFileSync(join(out, file), `${JSON.stringify(data, null, 2)}\n`);
const problems = [];
const joined = {
  scenes: null,
  requests: new Set(),
  backgrounds: null,
  anchors: null,
  shift: null,
  heights: null,
};
const ran = [];
const byService = {};
const sameList = (a, b) => a.length === b.length && a.every((name, i) => name === b[i]);
let pictures = 0;
for (const { folder, base } of folders) {
  for (const file of readdirSync(folder)) {
    if (file.endsWith(".json")) continue;
    if (existsSync(join(out, file))) problems.push(`${file}: written by two parts`);
    renameSync(join(folder, file), join(out, file));
    pictures++;
  }
  const done = read(folder, "ran.json");
  ran.push(...(done?.ran ?? []));
  if (done && !sameList(done.known, names))
    problems.push(
      `${folder}: the loop knew other scenes than the list: ${done.known.filter((n) => !names.includes(n)).join(", ") || "(order)"}`,
    );
  const scenes = read(folder, "scenes.json");
  if (!scenes) {
    problems.push(`${folder}: no scenes.json`);
    continue;
  }
  if (!joined.scenes) joined.scenes = { ...scenes, scenes: [], failed: [], skipped: [], shots: 0, slow: {} };
  // a scene that wrote its full address names the service of its part: the single run names the first one
  for (const s of scenes.scenes)
    if (typeof s.url === "string" && s.url.startsWith(base)) s.url = bases[0] + s.url.slice(base.length);
  joined.scenes.scenes.push(...scenes.scenes);
  joined.scenes.failed.push(...scenes.failed);
  joined.scenes.skipped.push(...scenes.skipped);
  joined.scenes.shots += scenes.shots;
  for (const [key, n] of Object.entries(scenes.slow))
    joined.scenes.slow[key] = (joined.scenes.slow[key] ?? 0) + n;
  byService[base] ??= new Set();
  for (const r of read(folder, "requests.json") ?? []) {
    joined.requests.add(r);
    byService[base].add(r);
  }
  const bg = read(folder, "backgrounds.json");
  if (bg) {
    joined.backgrounds ??= { ...bg, scenes: [] };
    joined.backgrounds.scenes.push(...bg.scenes);
  }
  const anchors = read(folder, "anchors.json");
  if (anchors) joined.anchors = { ...(joined.anchors ?? {}), ...anchors };
  const shift = read(folder, "layout-shift.json");
  if (shift) {
    joined.shift ??= { ...shift, steps: [], failures: [] };
    joined.shift.steps.push(...shift.steps);
    joined.shift.failures.push(...shift.failures);
  }
  const heights = read(folder, "textarea-heights.json");
  if (heights && joined.heights) problems.push("textarea-heights.json: written by two parts");
  if (heights) joined.heights = heights;
}
if (joined.scenes) write("scenes.json", joined.scenes);
write("requests.json", [...joined.requests].sort());
if (joined.backgrounds) write("backgrounds.json", joined.backgrounds);
if (joined.anchors) write("anchors.json", joined.anchors);
if (joined.shift) write("layout-shift.json", joined.shift);
if (joined.heights) write("textarea-heights.json", joined.heights);
// tools/time_requests.py asks each recorded address at the service whose base has its ids
write(
  "requests-by-service.json",
  Object.fromEntries(Object.entries(byService).map(([base, set]) => [base, [...set].sort()])),
);

// a prelude ran all its scenes; what failed in it stays in the folder and in scenes.json, marked as prelude
for (const { label, folder, scenes } of preludes) {
  const done = read(folder, "ran.json");
  if (!done || !sameList(done.ran, scenes))
    problems.push(
      `${label}, prelude: ran ${JSON.stringify(done?.ran ?? null)}, not ${JSON.stringify(scenes)}`,
    );
  for (const file of existsSync(folder) ? readdirSync(folder) : [])
    if (file.startsWith("failed-"))
      renameSync(join(folder, file), join(out, `prelude-${label.replace(/ /g, "-")}-${file}`));
  const report = read(folder, "scenes.json");
  if (!report) continue;
  joined.scenes ??= { ...report, scenes: [], failed: [], skipped: [], shots: 0, slow: {} };
  for (const f of report.failed) {
    joined.scenes.failed.push({ ...f, prelude: label });
    problems.push(`${label}, prelude: scene ${f.scene} failed`);
  }
  for (const [key, n] of Object.entries(report.slow)) {
    joined.scenes.slow[`${label}, prelude: ${key}`] = n;
    problems.push(`${label}, prelude: no answer for more than 4 s: ${key}`);
  }
  if (report.failed.length || Object.keys(report.slow).length) write("scenes.json", joined.scenes);
}
rmSync(work, { recursive: true, force: true });

// every scene ran once, every picture of the report is in the folder
const counted = new Map();
for (const name of ran) counted.set(name, (counted.get(name) ?? 0) + 1);
for (const name of chosen) if (!counted.has(name)) problems.push(`scene ${name}: ran in no part`);
for (const [name, n] of counted) {
  if (n > 1) problems.push(`scene ${name}: ran ${n} times`);
  if (!names.includes(name)) problems.push(`scene ${name}: not a scene of ui-review.mjs`);
}
for (const s of joined.scenes?.scenes ?? [])
  if (!existsSync(join(out, s.file))) problems.push(`picture ${s.file}: in scenes.json, not in the folder`);
console.log(
  `scenes: ${names.length} listed, ${chosen.length} chosen, ${counted.size} ran; pictures: ${pictures}, in scenes.json ${joined.scenes?.scenes.length ?? 0}`,
);
for (const p of problems) console.error(p);
if (problems.length || codes.some((c) => c !== 0)) process.exitCode = 1;
