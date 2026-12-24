// The scenes of tools/ui-review.mjs in parts that run at the same time, each on its own copy of the base with its
// own service (.github/workflows/ui-review.yml makes the copies and starts the services), then joined into one
// folder: the pictures and the JSON files are the ones a single run writes.
// Run from web/: node tools/ui-review-parts.mjs <light|dark> <desktop|phone> <folder> <service 1> [service 2 …]
//
// A part is a run of scenes in their order in ui-review.mjs, so a scene still sees what the scenes before it in its
// part did to the base; the scenes that depend on an earlier scene (TOGETHER) stay in one part. The scenes that
// measure time or frames (ALONE) run after the parts, by themselves, on the base of part 1. The job fails when a
// scene ran in no part or in two, or when a picture of the report is missing.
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
  // duplicates of the sample (scenes 45–50): the merge, its bar, cleared pairs, the scan finds the pair left
  ["45-review-duplicate", "50-duplicate-scan"],
  // deviations and the team work records (teamWorkRecords makes them once)
  ["63-deviation-empty", "68-decision-page"],
];
/** Seconds of a scene on CI (light, desktop); a scene not listed counts as DEFAULT. Only the sizes of the parts
 * depend on them. */
const SECONDS = {};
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

const units = [];
const inParts = names.filter((name) => !ALONE(name));
for (let i = 0; i < inParts.length; ) {
  const group = TOGETHER.find(([first]) => first === inParts[i]);
  const end = group ? inParts.indexOf(group[1], i) : i;
  if (group && end < 0) throw new Error(`${group[0]} … ${group[1]}: the last scene is not after the first`);
  units.push(inParts.slice(i, end + 1));
  i = end + 1;
}
for (const [first, last] of TOGETHER)
  if (!names.includes(first) || !names.includes(last)) throw new Error(`no scene ${first} or ${last}`);
const parts = cut(units, bases.length);
const alone = names.filter(ALONE);
for (const [i, p] of parts.entries())
  console.log(`part ${i + 1}: ${p.length} scenes, ${p[0]} … ${p.at(-1)}, ${bases[i]}`);
console.log(`alone after the parts: ${alone.length} scenes, ${bases[0]}`);

const folders = parts.map((_, i) => join(work, `part-${i + 1}`));
const codes = await Promise.all(
  parts.map((p, i) =>
    run([bases[i], theme, viewportName, folders[i]], { REVIEW_SCENES: p.join(",") }, `part ${i + 1}`),
  ),
);
if (alone.length) {
  folders.push(join(work, "alone"));
  codes.push(
    await run([bases[0], theme, viewportName, folders.at(-1)], { REVIEW_SCENES: alone.join(",") }, "alone"),
  );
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
let pictures = 0;
for (const folder of folders) {
  for (const file of readdirSync(folder)) {
    if (file.endsWith(".json")) continue;
    if (existsSync(join(out, file))) problems.push(`${file}: written by two parts`);
    renameSync(join(folder, file), join(out, file));
    pictures++;
  }
  ran.push(...(read(folder, "ran.json") ?? []));
  const scenes = read(folder, "scenes.json");
  if (!scenes) {
    problems.push(`${folder}: no scenes.json`);
    continue;
  }
  if (!joined.scenes) joined.scenes = { ...scenes, scenes: [], failed: [], skipped: [], shots: 0, slow: {} };
  joined.scenes.scenes.push(...scenes.scenes);
  joined.scenes.failed.push(...scenes.failed);
  joined.scenes.skipped.push(...scenes.skipped);
  joined.scenes.shots += scenes.shots;
  for (const [key, n] of Object.entries(scenes.slow))
    joined.scenes.slow[key] = (joined.scenes.slow[key] ?? 0) + n;
  for (const r of read(folder, "requests.json") ?? []) joined.requests.add(r);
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
rmSync(work, { recursive: true, force: true });

// every scene ran once, every picture of the report is in the folder
const counted = new Map();
for (const name of ran) counted.set(name, (counted.get(name) ?? 0) + 1);
for (const name of names) if (!counted.has(name)) problems.push(`scene ${name}: ran in no part`);
for (const [name, n] of counted) {
  if (n > 1) problems.push(`scene ${name}: ran ${n} times`);
  if (!names.includes(name)) problems.push(`scene ${name}: not a scene of ui-review.mjs`);
}
for (const s of joined.scenes?.scenes ?? [])
  if (!existsSync(join(out, s.file))) problems.push(`picture ${s.file}: in scenes.json, not in the folder`);
console.log(
  `scenes: ${names.length} listed, ${counted.size} ran; pictures: ${pictures}, in scenes.json ${joined.scenes?.scenes.length ?? 0}`,
);
for (const p of problems) console.error(p);
if (problems.length || codes.some((c) => c !== 0)) process.exitCode = 1;
