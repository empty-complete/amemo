// Scenes of the literature work for tools/ui-review.mjs (plan 2026-12-24-amemo-literature-plan, rule 3.5). Each part
// puts its own file here, lit-NN.mjs (lit-10a.mjs for a part with a letter), and edits no one else's:
//
//   export default ({ base, t, open, shot, phone, ... }) => ({ async "litNN-what"(page) { ... } });
//   export const only = { "litNN-what": "desktop" };       // optional: one window size only
//   export const storage = { "litNN-what": { key: "value" } };  // optional: localStorage of the page
//
// Scene names start with litNN- of their file. ui-review.mjs runs them after its own scenes, in both themes, on the
// desktop and on the phone. The literature dictionaries load here too: ui-review's t() knows their keys.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const features = join(here, "..", "..", "src", "features");
const PART = /^lit-(\d{2}[ab]?)\.mjs$/;
const SCENE = /^lit\d{2}[ab]?-[a-z0-9-]+$/;

/** The literature dictionaries (plan, rule 3.3); a part that has not come yet has no file. */
const DICTIONARIES = [
  "documents/i18n",
  "documents/cloud-i18n",
  "references/i18n",
  "styles/i18n",
  "zotero/i18n",
];

export function dictionaries(lang = "ru") {
  return DICTIONARIES.map((folder) => join(features, folder, `${lang}.json`))
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, "utf8")));
}

/** Every part's scenes, one object; a scene named outside its part or twice stops the run before any shot. */
export async function literatureScenes(ctx) {
  const scenes = {};
  const only = {};
  const storage = {};
  for (const file of readdirSync(here).sort()) {
    const match = PART.exec(file);
    if (!match) continue;
    const part = await import(pathToFileURL(join(here, file)).href);
    for (const [name, scene] of Object.entries(part.default(ctx))) {
      if (!SCENE.test(name) || !name.startsWith(`lit${match[1]}-`))
        throw new Error(`${file}: the scene «${name}» is not named lit${match[1]}-…`);
      if (name in scenes) throw new Error(`${file}: the scene «${name}» is there twice`);
      scenes[name] = scene;
    }
    for (const [name, value] of Object.entries(part.only ?? {})) only[name] = value;
    for (const [name, value] of Object.entries(part.storage ?? {})) storage[name] = value;
  }
  return { scenes, only, storage };
}
