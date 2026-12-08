# Memory map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The map is called the memory map everywhere. A dragged record pulls its neighbours and the map settles within two seconds, in 2D and 3D, at 30 frames per second on 1138 and 10 000 atoms. Every record follows one size rule. The statistics panel opens over the map in plain words, the All / Mine / AI control is larger, and the filters open in a panel on the right.

**Architecture:** Part 3 of [the 0.1.0a13 review](../specs/2026-12-08-amemo-ux-overhaul-design.md). Task 1 renames `features/sky` to `features/map` with `git mv` and a one-off script, and a Vitest guard keeps the old words out of web code. A side-effect module imported first by `main.tsx` moves values saved under the old names once. Size comes from one function of distinct displayed neighbours. The 2D renderer paints records in batches, because the 10 000-atom map pans at 13.7 fps today. A small engine (`features/map/physics.ts`) owns live physics. It runs only from the first drag event until the map settles. The force-graph and 3d-force-graph engines stay idle, so the map still opens at rest exactly where `placeMap` puts it. The statistics and filter panels become overlays on the map stage, with CSS `@starting-style` transitions that are off under `prefers-reduced-motion`.

**Tech Stack:** React 19, force-graph 1.52 (canvas 2D), 3d-force-graph 1.80 / three-forcegraph 1.43, Vitest + Testing Library (jsdom), Playwright (mock build and real service), Biome, Python 3.12 (tools, pytest).

**Tests run only in GitHub Actions** (`AGENTS.md`). Lint and type-check locally (`cd web && npx biome check <paths> && npx tsc -b`) before each commit. Do not run Vitest or Playwright locally. Push after every task and wait for the jobs that task names:

| Job | Workflow | What it runs |
|---|---|---|
| `web` | `.github/workflows/web.yml` | `npm run lint`, `typecheck`, `npm test` (Vitest: `src/**`, `tests/**`), `build`, `chunks`, `size`, mock e2e `npm run e2e` (projects `desktop`, `phone`) |
| `web-service` | `.github/workflows/web.yml` | Step «Measure capture, local search and a moving map on isolated databases» (`bench/map.spec.ts` on 1138 and 10 000 atoms, seeded by `tools/seed_map_benchmark.py`); step «e2e против службы» (`e2e/service/*`) |
| `test` | `.github/workflows/ci.yml` | `ruff check amemo tests tools`, `pytest` |
| `commits` | `.github/workflows/commits.yml` | English Conventional Commits |

If a run hangs, close and reopen the PR to restart it.

**Evidence behind the decisions.** CI run 47935426708 (main, 2026-12-07), artifact `map-benchmark`:

| Atoms | Links | Load | Pan fps |
|---|---|---|---|
| 1138 | 2488 | 1364 ms | 60.0 |
| 10 000 | 22 260 | 4501 ms | 13.7 |

At 10 000 atoms the canvas cannot hold 30 fps before any physics runs. force-graph fills every record separately (`paintNodes` in `node_modules/force-graph/dist/force-graph.mjs`). It builds a `color-mix(...)` string for each of 22 260 links on every frame. Every 800 ms it also strokes each link onto its hover canvas. Task 5 removes these costs before Tasks 7–9 add physics.

**Today's physics, which Tasks 6–8 replace.** `SkyCanvas.tsx` sets `d3Force("charge", null).d3Force("center", null)` and keeps only the link force with `distance = rest` (the placed length). A full load sets `warmupTicks(0).cooldownTicks(0)`. force-graph's drag handler calls `d3AlphaTarget(0.3).resetCountdown()` on every move. With `cooldownTicks(0)`, the next `layoutTick` runs `++cntTicks > cooldownTicks` and stops before it ever ticks. So today the dragged record moves alone (the handler sets its `fx/fy`), its links stretch, and nothing follows. `Sky3D.tsx` behaves the same way.

**State of the branch.** Part 2 (shared left column, `web/src/app/shell/Sidebar.tsx`) is already on `feat/ux-overhaul`. This plan continues on that branch. It changes navigation code only where the rename touches it: `Sidebar.tsx` reads `useCorePlugin("sky.home")` and `t("sky.name")`.

**Notes for other parts.** Part 5's plan (`2026-12-08-amemo-settings-cleanup.md`) deletes `settings.sky_label*`. After Task 1 these keys are `settings.map_label*`. Part 6 (objects as atoms) builds on the single size rule of Task 4 and drops the `object` family flag only where its own plan says so.

---

## File map

| Path (after Task 1) | Responsibility |
|---|---|
| `web/src/features/map/MemoryMap.tsx` (was `sky/Sky.tsx`) | Map window: data, filters, author scope, card, e2e handle `window.__amemoMap` |
| `web/src/features/map/MapCanvas.tsx` (was `SkyCanvas.tsx`) | 2D renderer on force-graph |
| `web/src/features/map/Map3D.tsx` (was `Sky3D.tsx`) | 3D renderer on 3d-force-graph |
| `web/src/features/map/MapCard.tsx` (was `StarCard.tsx`) | Card of the selected record |
| `web/src/features/map/model.ts` | `MapNode`, `MapModel`, `buildMap`, `nodeRadius`, labels, arrows |
| `web/src/features/map/layout.ts` | `placeMap` (was `placeSky`), `restLength`, `fillPositions` |
| `web/src/features/map/paint.ts` (new) | Batched node painting for 2D |
| `web/src/features/map/physics.ts` (new) | Live physics engine, drag scope, session positions |
| `web/src/features/map/map.css` (was `sky.css`) | Map window styles |
| `web/src/features/home/HomeMap.tsx` (was `HomeSky.tsx`) | Map screen: header, statistics, filters |
| `web/src/app/migrate-storage.ts` (new) | One-time move of saved values from the old names |
| `web/tests/naming.test.ts` (new) | Guard: no "sky"/"star" words in web code |
| `web/e2e/map*.spec.ts` (were `sky*.spec.ts`) | Mock e2e of the map |
| `web/e2e/map-migration.spec.ts` (new) | Mock e2e of the storage move |
| `web/bench/map.spec.ts` | Benchmark: pan, capture, search, and now drag |

---

### Task 1: Rename the map in web code

**Files:**
- Move: `web/src/features/sky/` → `web/src/features/map/` (`Sky.tsx` → `MemoryMap.tsx`, `Sky.test.tsx` → `MemoryMap.test.tsx`, `SkyCanvas.tsx` → `MapCanvas.tsx`, `Sky3D.tsx` → `Map3D.tsx`, `StarCard.tsx` → `MapCard.tsx`, `sky.css` → `map.css`)
- Move: `web/src/features/home/HomeSky.tsx` → `HomeMap.tsx`, `HomeSky.test.tsx` → `HomeMap.test.tsx`
- Move: `web/e2e/sky.spec.ts` → `map.spec.ts`, `sky-colors` → `map-colors`, `sky-framing` → `map-framing`, `sky-history` → `map-history`, `sky-keyboard` → `map-keyboard`
- Move: `docs/assets/readme/{en,ru}/demo-sky.gif` → `demo-map.gif`, `sky-light.png` → `map-light.png`, `sky-dark.png` → `map-dark.png`
- Modify (by script): every `*.ts`, `*.tsx`, `*.css` and i18n `*.json` under `web/src`, `web/e2e/**`, `web/bench/map.spec.ts`, `web/tools/*.mjs`, `web/.size-limit.json`
- Modify (by hand): `web/src/features/map/colors.ts`, `web/src/features/record/SidePanel.tsx`, `web/src/setup/Carousel.tsx`, `README.md`, `README.ru.md`
- Create: `web/tests/naming.test.ts`

- [ ] **Step 1: Write the guard test**

```ts
// web/tests/naming.test.ts
// @vitest-environment node
// The map is the memory map everywhere: no "sky" or "star" in web code (spec 2026-12-08, part 3).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["src", "e2e", "bench", "tools"];
const FILES = [".size-limit.json"];
const TEXT = /\.(ts|tsx|mjs|css|json)$/;
// These files must still name the old keys to move or test them (Task 3).
const LEGACY = new Set([
  "src/app/migrate-storage.ts",
  "src/app/migrate-storage.test.ts",
  "e2e/map-migration.spec.ts",
  "tests/naming.test.ts",
]);
const OLD = /(?<![a-z])sky|Sky|\b[Ss]tars?\b|(?<![а-яё])[Нн]еб(?:о|а|е|у|ом)(?![а-яё])|[Зз]в[её]зд/;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(path);
    return TEXT.test(entry.name) ? [path] : [];
  });
}

test("web code calls the map the memory map", () => {
  const found = [...ROOTS.flatMap(walk), ...FILES]
    .filter((path) => !LEGACY.has(path.split("\\").join("/")))
    .flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, i) => (OLD.test(line) ? [`${path}:${i + 1}: ${line.trim()}`] : [])),
    );
  expect(found).toEqual([]);
});
```

- [ ] **Step 2: Move files with history**

```bash
cd /home/zeefy/projects/amemo
git mv web/src/features/sky web/src/features/map
cd web/src/features/map
git mv Sky.tsx MemoryMap.tsx && git mv Sky.test.tsx MemoryMap.test.tsx
git mv SkyCanvas.tsx MapCanvas.tsx && git mv Sky3D.tsx Map3D.tsx
git mv StarCard.tsx MapCard.tsx && git mv sky.css map.css
cd ../home && git mv HomeSky.tsx HomeMap.tsx && git mv HomeSky.test.tsx HomeMap.test.tsx
cd ../../../e2e
for s in "" -colors -framing -history -keyboard; do git mv "sky$s.spec.ts" "map$s.spec.ts"; done
cd ../../docs/assets/readme
for l in en ru; do
  git mv $l/demo-sky.gif $l/demo-map.gif
  git mv $l/sky-light.png $l/map-light.png
  git mv $l/sky-dark.png $l/map-dark.png
done
```

- [ ] **Step 3: Make the hand edits the script cannot infer**

In `web/src/features/map/colors.ts` the colour fields named after the sky become `bg` and `bg2`:

```ts
export interface SkyColors {
  bg: string;
  bg2: string;
```

```ts
    bg: v("--sky"),
    bg2: v("--sky-2"),
```

(The script then renames `SkyColors` and the CSS variables.)

In `web/src/features/record/SidePanel.tsx`, `load()`, replace

```ts
      // прежнее имя вкладки графа — sky
      tab: v.tab === "sky" ? "sky.record" : typeof v.tab === "string" ? v.tab : "source",
```

with

```ts
      // tabs saved under the map's former name are moved once by app/migrate-storage.ts
      tab: typeof v.tab === "string" ? v.tab : "source",
```

In `web/src/setup/Carousel.tsx`: `const SCENES = ["map", "write", "source", "review", "card"] as const;`

In `README.md` and `README.ru.md` only the asset paths change in this task (prose follows in Task 2):

```bash
cd /home/zeefy/projects/amemo
sed -i -E 's#readme/(en|ru)/sky-(light|dark)\.png#readme/\1/map-\2.png#g; s#readme/(en|ru)/demo-sky\.gif#readme/\1/demo-map.gif#g' README.md README.ru.md
```

- [ ] **Step 4: Run the one-off rename script**

Save it outside the repository (for example `/tmp/rename_map.py`). Do not commit it. Run `python3 /tmp/rename_map.py /home/zeefy/projects/amemo/web`.

```python
#!/usr/bin/env python3
"""One-off rename of the memory map in web code (docs/superpowers/plans/2026-12-08-amemo-memory-map.md, Task 1)."""
import re
import sys
from pathlib import Path

web = Path(sys.argv[1]).resolve()


def files(*globs):
    out = set()
    for g in globs:
        out |= {p for p in web.glob(g) if p.is_file() and "node_modules" not in p.parts}
    return sorted(out)


CODE = files("src/**/*.ts", "src/**/*.tsx", "e2e/**/*.ts", "bench/**/*.ts", "tools/*.mjs", ".size-limit.json")
CSS = files("src/**/*.css")
I18N = files("src/i18n/*.json", "src/setup/i18n/*.json")

RU = [("созвездия", "графа"), ("созвездие", "граф"), ("звёздами", "атомами"), ("звездами", "атомами"),
      ("звёздам", "атомам"), ("звёзды", "атомы"), ("звезды", "атома"), ("звездой", "атомом"), ("звезде", "атому"),
      ("звезду", "атом"), ("звезда", "атом"), ("звёзд", "атомов"), ("звезд", "атомов"),
      ("небом", "картой"), ("небе", "карте"), ("неба", "карты"), ("небу", "карте"), ("небо", "карта")]


def russian(text):
    for old, new in RU:
        for o, n in ((old, new), (old.capitalize(), new.capitalize())):
            text = re.sub(rf"(?<![а-яё]){o}(?![а-яё])", n, text)
    return text


PATHS = [(r"features/sky/", "features/map/"), (r"\.\./sky/", "../map/"), (r'"\./Sky"', '"./MemoryMap"'),
         (r'"\.\./map/Sky"', '"../map/MemoryMap"'), (r"\./sky\.css", "./map.css")]
SHARED = [  # CSS classes and variables, storage keys, translation keys, wherever they appear
    (r"skywin", "memory-map-window"), (r"sky__", "memory-map__"), (r"starcard", "mapcard"),
    (r"side__panel--sky", "side__panel--map"), (r"entity-sky-h", "entity-map-h"),
    (r"--sky-2\b", "--map-bg-2"), (r"--sky-ink\b", "--map-ink"), (r"--sky-muted\b", "--map-muted"),
    (r"--sky(?![\w-])", "--map-bg"), (r"\bamemo\.sky\.", "amemo.map."), (r"\bsky_label", "map_label"),
    (r"\breview\.sky\b", "review.map"), (r"([\"'`])sky\.", r"\1map."), (r"\bcolors\.sky\b", "colors.bg"),
    (r'className="sky"', 'className="memory-map"'), (r'"\.sky"', '".memory-map"'),
]
WORDS = {
    "HomeSky": "HomeMap", "SkyCanvasApi": "MapCanvasApi", "SkyCanvasProps": "MapCanvasProps",
    "SkyCanvas": "MapCanvas", "Sky3D": "Map3D", "SkySummary": "MapSummary", "SkyProps": "MemoryMapProps",
    "SkyView": "MapView", "SkyScope": "MapScope", "SkyColors": "MapColors", "StarCard": "MapCard",
    "skyMaterialColors": "mapMaterialColors", "useSkyColors": "useMapColors", "skyColors": "mapColors",
    "buildSky": "buildMap", "placeSky": "placeMap", "skyBus": "mapBus", "__amemoSky": "__amemoMap",
    "WindowWithSky": "WindowWithMap", "skyScene": "mapScene", "skyProjection": "mapProjection",
    "setStar": "setMapNode", "useStar": "useMapNode", "drawStar": "drawNode", "Star": "MapNode",
    "Stars": "Nodes", "sky2": "bg2",
}
COMMENT = re.compile(r"^\s*(//|/\*|\*|\{/\*)")


def code(path, text):
    for p, r in PATHS + SHARED:
        text = re.sub(p, r, text)
    for old, new in WORDS.items():
        text = re.sub(rf"\b{old}\b", new, text)
    rel = path.relative_to(web).as_posix()
    tests = rel.startswith(("e2e/", "bench/"))
    tools = rel.startswith("tools/")
    if tests:
        sky_type = "MapHandle"
    elif rel.endswith("MemoryMap.tsx") or re.search(r'from "(\./|\.\./map/)MemoryMap"', text):
        sky_type = "MemoryMap"
    else:
        sky_type = "MapModel"
    text = re.sub(r"\bSky\b", sky_type, text)
    obstacles = rel in ("src/features/map/model.ts", "src/features/map/MapCanvas.tsx")
    lines = []
    for line in text.split("\n"):
        prose = bool(COMMENT.match(line))
        if tests and not prose:
            line = re.sub(r"\bstar(?=\()", "placedNode", line)
            line = re.sub(r"\bfunction star\b", "function placedNode", line)
        line = re.sub(r"\bstars\b", "obstacles" if obstacles and not prose else "nodes", line)
        line = re.sub(r"\bstar\b", "node", line)
        line = re.sub(r"\bsky\b", "map" if prose or tools else ("memoryMap" if tests else "model"), line)
        lines.append(russian(line))
    return "\n".join(lines)


def css(path, text):
    for p, r in SHARED:
        text = re.sub(p, r, text)
    text = re.sub(r"\.sky(?![\w-])", ".memory-map", text)
    text = re.sub(r"\bsky\b", "map", text)
    return russian(text)


def i18n(path, text):
    text = re.sub(r'^  "sky": \{', '  "map": {', text, flags=re.M)
    text = re.sub(r'^    "sky": "', '    "map": "', text, flags=re.M)
    text = re.sub(r'"sky_label', '"map_label', text)
    return re.sub(r'"sky\.(home|record|entity)"', r'"map.\1"', text)


for group, fn in ((CODE, code), (CSS, css), (I18N, i18n)):
    for path in group:
        old = path.read_text(encoding="utf-8")
        new = fn(path, old)
        if new != old:
            path.write_text(new, encoding="utf-8")
            print("renamed in", path.relative_to(web))
```

- [ ] **Step 5: Review what the script cannot judge**

1. `git diff -U0 -- web | grep '^+' | grep -E '^\+\s*(//|\*|/\*)'`: read every changed comment. Russian case endings after «атом» may need a fix (for example «новая атом» → «новый атом»). An English comment that now says "model" where it means the map should say "map".
2. `git grep -n "MapModel" -- web/src`: the name must appear only where the old code meant the model type from `model.ts` (`model.ts`, `roles.ts`, `MapCard.tsx`, `MapCanvas.tsx`, `HomeRoles.test.tsx`, `roles.test.ts`). `MemoryMap` must appear only where the old code meant the component.
3. `git grep -nw "model" -- web/src/features/map/MemoryMap.tsx web/src/features/map/MapCanvas.tsx web/src/features/map/Map3D.tsx web/src/features/map/MapCard.tsx`: each hit is the map model value (prop `model`, `props.model`, `p.model`, `const model = useMemo(...)`). Nothing else in these files may be called `model`.
4. Run `cd web && npx tsc -b && npx biome check .` and fix what they report.
5. Confirm the guard has nothing to find: `cd web && grep -rnP "(?<![a-z])sky|Sky|\b[Ss]tars?\b|[Зз]в[её]зд|(?<![а-яё])[Нн]еб(?:о|а|е|у|ом)(?![а-яё])" src e2e bench tools .size-limit.json` prints nothing.

Expected new names (spot-check): `MemoryMap`, `MemoryMapProps`, `MapSummary`, `MapCanvas` with `MapCanvasApi`/`MapCanvasProps`, `Map3D`, `MapCard` (props `node`, `model`), `MapNode`, `MapModel`, `buildMap`, `placeMap`, `mapBus` (event field `node`), `MapColors` (fields `bg`, `bg2`), `useMapColors`, `MapScope`, `MapView`, `window.__amemoMap`, classes `memory-map`, `memory-map-window`, `memory-map__canvas`, `mapcard__*`, `side__panel--map`, CSS tokens `--map-bg`, `--map-bg-2`, `--map-ink`, `--map-muted`, translation namespaces `map.*` and `review.map`, plugin ids `map.home`, `map.record`, `map.entity`, storage keys `amemo.map.label`, `amemo.map.scope`, chunk names `MapCanvas-*.js`, `Map3D-*.js` in `.size-limit.json` and `tools/check-chunks.mjs`, readme scenes `map` in `tools/readme-shots.mjs` and `tools/readme-gifs.mjs`.

- [ ] **Step 6: Commit and check CI** (`web` job: guard test, every Vitest suite, lint, typecheck, `chunks`, `size`, mock e2e; `web-service` job: benchmark and service e2e use `__amemoMap`)

```bash
git add -A web docs/assets/readme README.md README.ru.md
git commit -m "refactor(web): rename the sky to the memory map in code, styles, translations and tests"
git push
```

---

### Task 2: Rename the map in documents and Python tools

**Files:**
- Modify: `README.md`, `README.ru.md`, `docs/assets/readme/README.md`, `web/DESIGN.md`, `web/.impeccable/design.json`
- Modify: `docs/superpowers/plans/2026-12-04-amemo-full-cycle.md`, `docs/superpowers/plans/2026-12-04-amemo-graph-roles.md`, `docs/superpowers/plans/2026-12-08-amemo-unified-navigation.md`, `docs/superpowers/specs/2026-12-04-amemo-legacy-requirements.md`, `docs/superpowers/specs/2026-12-04-amemo-personal-memory-design.md`, and `docs/superpowers/plans/2026-12-08-amemo-settings-cleanup.md` once it is committed
- Modify: `tools/readme_assets.py`, `tools/seed_sample_en.py`, `tests/test_recipes_graph.py`
- Leave as history: `docs/superpowers/plans/2026-11-*`, `docs/superpowers/specs/2026-11-*`, variant HTML. Also leave section 3 of `2026-12-08-amemo-ux-overhaul-design.md` and line 11 of the unified-navigation plan: they describe the rename itself. Links to November files keep those file names (for example `2026-11-07-amemo-subproject-5c-sky.md`).

- [ ] **Step 1: README prose**

`README.md`:
- line 40 `alt`: `The memory map: records and objects from the sample base, with folders and family filters`
- line 194: `**The memory map.** Explore the records of the sample base and their links. Arrow keys pick a record and <kbd>Enter</kbd> opens it.`
- line 196 `alt`: `The memory map lays itself out, arrow keys select records, and Enter opens a record with its quoted source`
- lines 288–289: `- **Memory map.** The records and their links, colored by family (source, work, object); a new` / `  record flashes as it lands. A 3D view loads on request.`

`README.ru.md`:
- line 40 `alt`: `Карта памяти: атомы и объекты из образца базы`
- line 193: `**Карта памяти.** Записи из образца базы и связи между ними. Стрелки выбирают запись, <kbd>Enter</kbd> открывает её.`
- line 195 `alt`: `Карта памяти укладывается, стрелки выбирают записи, Enter открывает запись с цитатой из источника`
- lines 286–287: `- **Карта памяти.** Записи и связи в цветах семей (источник, работа, объект); новая запись вспыхивает` / `  на своём месте. 3D-вид грузится по запросу.`

`docs/assets/readme/README.md`: rows 15 and 33 use `` `map` ``; row 15 text `The whole base as a memory map, family filters, folders`; line 25 `the map 1000 px`; row 33 text `The memory map laying itself out, arrows to pick a record, <kbd>Enter</kbd> to open its record`.

- [ ] **Step 2: Design notes**

`web/DESIGN.md`:
- 28–29: `  map-bg: "oklch(17% 0.022 266)"` and `  map-ink: "oklch(92% 0.01 265)"`
- 120: `**Creative North Star: «Тихий список рядом с картой памяти»**`
- 131: `- Карта памяти — единственная тёмная выразительная поверхность; в ней живут цвета семей.`
- 143: `- **Синий источника** (#2a78d6): точка вида и точки записей-источников на карте.`
- 157: `- **Фон карты** (`oklch(17% 0.022 266)`) и его текст (`map-ink`) — только внутри карты памяти.`
- 164: `**Правило семьи в точке.** Цвет семьи живёт в точке, узле карты и подложке пилюли. Заголовки, фон страниц и кнопки семьями не красятся.`
- 243: `### Карта памяти (signature)`
- 244: replace the opening `В нынешнем обзоре на тёмном `sky` звёзды окрашены семьёй, связи — тонкие линии, новая запись вспыхивает. В карточке сущности и под пунктом проверки — окно неба с этой записью в центре.` with `На тёмном фоне `map-bg` узлы окрашены семьёй, связи — тонкие линии, новая запись вспыхивает. В карточке сущности и под пунктом проверки — окно карты с этой записью в центре.` and keep the rest of the line.
- 264: `- **Don't** добавлять графики и диаграммы на рабочие экраны — карта памяти единственная визуализация.`

`web/.impeccable/design.json`: key `"sky"` → `"map-bg"`, `"displayName": "Ночное небо"` → `"Фон карты памяти"`.

- [ ] **Step 3: Current plans and specs**

Apply the identifier table of Task 1, Step 5 to code, paths and keys in the listed documents (`features/sky/` → `features/map/`, `HomeSky` → `HomeMap`, `SkyCanvas` → `MapCanvas`, `Sky3D` → `Map3D`, `StarCard` → `MapCard`, `sky.name` → `map.name`, `sky.home` → `map.home`, `settings.sky_label*` → `settings.map_label*`, `__amemoSky` → `__amemoMap`, `sky.css` → `map.css`). Write Russian prose «небо»/«звезда» as «карта памяти»/«атом» (or «узел»). Check: `grep -n -i -P "(?<![a-z])sky|звёзд|звезд|(?<![а-яё])неб(о|а|е|у|ом)(?![а-яё])" <file>` leaves only the lines named as history above.

- [ ] **Step 4: Python tools and tests**

`tools/readme_assets.py`: theme keys `sky` → `map_bg`, `sky2` → `map_bg2`, `sky_text` → `map_text`, `sky_text2` → `map_text2`, `sky_panel` → `map_panel` (lines 19, 25 and every `t["..."]`); `def sky_window` → `def map_window`; line 163 `defs, map_view = map_window(700, 28, 872, 344, t, 22, "bmap")`; line 165 `stars, nodes = constellation(` → `dots, nodes = constellation(`; line 170 `map_view, f'<g clip-path="url(#bclip)">{dots}</g>',`.

`tools/seed_sample_en.py:328`: `# documents next to what they describe, so the memory map has no loose records`.

`tests/test_recipes_graph.py:549`: `def test_overview_takes_hubs_then_their_neighbours_so_the_map_has_lines(kb):`.

- [ ] **Step 5: Commit and check CI** (`test` job: ruff over `tools`, pytest with the renamed test; `commits` job)

```bash
git add README.md README.ru.md docs web/DESIGN.md web/.impeccable/design.json tools/readme_assets.py tools/seed_sample_en.py tests/test_recipes_graph.py
git commit -m "docs: call the map the memory map in READMEs, design notes and current plans"
git push
```

---

### Task 3: Move values saved under the old names once

The old names live in `localStorage` only:
- `amemo.sky.label` and `amemo.sky.scope` (`features/map/prefs.ts`)
- plugin ids inside `amemo.core.off` (`features/settings/store.ts`, read by `useCorePlugin`)
- the side panel tab inside `amemo.side` (`features/record/SidePanel.tsx`): `"sky"` from before the plugin era, `"sky.record"` since then

The tab is not part of any address. The map's addresses (`/?view=map`, `?center=`, `?author=`, `?molecule=`) contain no old name, so old links keep working without a redirect. `settings/store.ts` and `prefs.ts` read storage when their modules are evaluated, so the move must run in a module that `main.tsx` imports before anything else.

**Files:**
- Create: `web/src/app/migrate-storage.ts`, `web/src/app/migrate-storage.test.ts`, `web/e2e/map-migration.spec.ts`
- Modify: `web/src/main.tsx` (first import)

- [ ] **Step 1: Failing unit test**

```ts
// web/src/app/migrate-storage.test.ts
import { migrateStorage } from "./migrate-storage";

class Memory {
  private data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

test("values saved under the old name move to the memory map's names", () => {
  const store = new Memory();
  store.setItem("amemo.sky.label", "48");
  store.setItem("amemo.sky.scope", '{"tag":["wind"]}');
  store.setItem("amemo.core.off", '["sky.home","sky.entity","other"]');
  store.setItem("amemo.side", '{"width":500,"tab":"sky","collapsed":true}');
  migrateStorage(store);
  expect(store.getItem("amemo.map.label")).toBe("48");
  expect(store.getItem("amemo.map.scope")).toBe('{"tag":["wind"]}');
  expect(store.getItem("amemo.sky.label")).toBeNull();
  expect(store.getItem("amemo.sky.scope")).toBeNull();
  expect(JSON.parse(store.getItem("amemo.core.off") ?? "null")).toEqual(["map.home", "map.entity", "other"]);
  expect(JSON.parse(store.getItem("amemo.side") ?? "null")).toEqual({
    width: 500,
    tab: "map.record",
    collapsed: true,
  });
});

test("the plugin-era tab name moves too", () => {
  const store = new Memory();
  store.setItem("amemo.side", '{"tab":"sky.record"}');
  migrateStorage(store);
  expect(store.getItem("amemo.side")).toBe('{"tab":"map.record"}');
});

test("a value already saved under the new name wins, and the move runs only once", () => {
  const store = new Memory();
  store.setItem("amemo.map.label", "24");
  store.setItem("amemo.sky.label", "48");
  migrateStorage(store);
  expect(store.getItem("amemo.map.label")).toBe("24");
  store.setItem("amemo.core.off", '["sky.record"]');
  migrateStorage(store);
  expect(store.getItem("amemo.core.off")).toBe('["sky.record"]');
});

test("unreadable saved values stay as they are", () => {
  const store = new Memory();
  store.setItem("amemo.core.off", "{broken");
  store.setItem("amemo.side", "[]");
  migrateStorage(store);
  expect(store.getItem("amemo.core.off")).toBe("{broken");
  expect(store.getItem("amemo.side")).toBe("[]");
});
```

- [ ] **Step 2: Implement**

```ts
// web/src/app/migrate-storage.ts
// One-time move of values saved under the map's former name «sky» (spec 2026-12-08, part 3). main.tsx imports this
// module first: settings/store.ts and map/prefs.ts read localStorage as soon as they are evaluated.
const DONE = "amemo.migrated.map";
const KEYS: readonly (readonly [string, string])[] = [
  ["amemo.sky.label", "amemo.map.label"],
  ["amemo.sky.scope", "amemo.map.scope"],
];
const PLUGINS: Readonly<Record<string, string>> = {
  "sky.home": "map.home",
  "sky.record": "map.record",
  "sky.entity": "map.entity",
};
const SIDE_TABS = new Set(["sky", "sky.record"]);

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const parse = (text: string | null): unknown => {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export function migrateStorage(store: Store) {
  if (store.getItem(DONE)) return;
  for (const [from, to] of KEYS) {
    const value = store.getItem(from);
    if (value != null && store.getItem(to) == null) store.setItem(to, value);
    store.removeItem(from);
  }
  const off = parse(store.getItem("amemo.core.off"));
  if (Array.isArray(off))
    store.setItem(
      "amemo.core.off",
      JSON.stringify([...new Set(off.map((id) => PLUGINS[String(id)] ?? String(id)))]),
    );
  const side = parse(store.getItem("amemo.side"));
  if (side && typeof side === "object" && !Array.isArray(side) && SIDE_TABS.has(String((side as { tab?: unknown }).tab)))
    store.setItem("amemo.side", JSON.stringify({ ...side, tab: "map.record" }));
  store.setItem(DONE, "1");
}

try {
  migrateStorage(window.localStorage);
} catch {
  // no storage (private window): nothing was saved under the old names
}
```

- [ ] **Step 3: Import it first.** The first line of `web/src/main.tsx` becomes:

```ts
import "./app/migrate-storage";
```

Biome keeps a side-effect import in place: it splits import groups and is never moved.

- [ ] **Step 4: Browser check of the real startup order**

```ts
// web/e2e/map-migration.spec.ts
import { expect, test } from "@playwright/test";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";

test("settings saved under the old name are moved once on startup", async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("amemo.sky.scope", JSON.stringify({ kind: "fact" }));
    localStorage.setItem("amemo.core.off", JSON.stringify(["sky.record"]));
    localStorage.setItem("amemo.side", JSON.stringify({ width: 440, tab: "sky", collapsed: false }));
  });
  await page.goto("./");
  const stored = await page.evaluate(() => ({
    scope: localStorage.getItem("amemo.map.scope"),
    old: localStorage.getItem("amemo.sky.scope"),
    off: localStorage.getItem("amemo.core.off"),
    side: localStorage.getItem("amemo.side"),
  }));
  expect(stored).toEqual({
    scope: '{"kind":"fact"}',
    old: null,
    off: '["map.record"]',
    side: '{"width":440,"tab":"map.record","collapsed":false}',
  });
  // the neighbourhood tab that was switched off under the old id stays off
  await page.goto(`./atom/${A3}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Окрестность" })).toHaveCount(0);
});
```

- [ ] **Step 5: Commit and check CI** (`web` job: `migrate-storage.test.ts`, guard test, mock e2e `map-migration.spec.ts` on `desktop` and `phone`)

```bash
git add web/src/app/migrate-storage.ts web/src/app/migrate-storage.test.ts web/src/main.tsx web/e2e/map-migration.spec.ts
git commit -m "feat(web): move map settings saved under the old name once on startup"
git push
```

---

### Task 4: One size rule for every record

Size depends on the number of distinct neighbours over any displayed link, including «о чём» (`about`) and other structural links. Objects get no minimum and no extra ring; only the family colour tells kinds apart. Role statistics come from `/graph/roles` and keep counting verified semantic links only. `roles.ts` and the server do not change.

**Files:**
- Modify: `web/src/features/map/model.ts`, `web/src/features/map/model.test.ts`, `web/src/features/map/MapCanvas.tsx` (`drawNode`), `web/src/features/map/Map3D.tsx` (`nodeVal`), `web/src/features/home/HomeMap.tsx` (legend), `web/src/features/home/home.css`, `web/src/i18n/ru.json`, `web/src/i18n/en.json`

- [ ] **Step 1: Failing tests.** In `model.test.ts`, change the import to `import { arrowNeighbour, buildMap, dimmed, labelOrder, nodeRadius, placeLabels, POINT_RADIUS, visibleLabels } from "./model";`. Replace the first test (`"atom radius follows distinct displayed atom neighbours across current explicit relations"`) with:

```ts
test("one size rule for every record: distinct neighbours over any link, objects included", () => {
  const hub = atom("atm:hub");
  const twin = atom("atm:twin");
  const object = { ...atom("ent:object"), family: "object" as const, degree: 0 };
  const lonelyObject = { ...atom("ent:lonely"), family: "object" as const, degree: 12 };
  const alone = atom("atm:alone");
  const leaves = Array.from({ length: 8 }, (_, i) => atom(`atm:leaf-${i}`));
  const graph: Graph = {
    ref: null,
    truncated: false,
    total: 13,
    nodes: [hub, twin, object, lonelyObject, alone, ...leaves],
    edges: [
      ...leaves.map((leaf) => edge(leaf.ref, hub.ref, "about")),
      ...leaves.map((leaf) => edge(leaf.ref, hub.ref, "refines")), // the same neighbour twice counts once
      ...leaves.slice(0, 4).map((leaf) => edge(leaf.ref, object.ref, "about")),
      ...leaves.slice(0, 4).map((leaf) => edge(twin.ref, leaf.ref, "see_also")),
    ],
  };
  const map = buildMap(graph);
  const r = (ref: string) => map.byId.get(ref)?.r ?? Number.NaN;
  expect(r(alone.ref)).toBe(POINT_RADIUS);
  expect(r(lonelyObject.ref)).toBe(POINT_RADIUS); // an object without links is a dot, whatever its stored degree
  expect(r(hub.ref)).toBeCloseTo(nodeRadius(8));
  expect(r(object.ref)).toBeCloseTo(nodeRadius(4));
  expect(r(twin.ref)).toBe(r(object.ref)); // an atom and an object with as many neighbours are the same size
  expect(r(hub.ref)).toBeGreaterThan(r(object.ref));
});

test("node radius grows sublinearly from a dot and stops at four dots", () => {
  expect(nodeRadius(0)).toBe(POINT_RADIUS);
  expect(nodeRadius(3) - nodeRadius(0)).toBeGreaterThan(nodeRadius(6) - nodeRadius(3));
  for (let n = 0; n < 200; n++) expect(nodeRadius(n + 1)).toBeGreaterThanOrEqual(nodeRadius(n));
  expect(nodeRadius(1000)).toBe(4 * POINT_RADIUS);
});
```

In `"a bounded view ignores structural and missing endpoints, and collapses duplicate records and triples"`, replace the two radius lines with:

```ts
  expect(s.byId.get(a.ref)?.r).toBeCloseTo(nodeRadius(3)); // b, c and the object, over any link
  expect(s.byId.get(object.ref)?.r).toBeCloseTo(nodeRadius(1));
```

Rename the test `"a bounded view ignores structural and missing endpoints, and collapses duplicate records and triples"` to `"a bounded view ignores missing endpoints and collapses duplicate records and triples"`. In the test that contains `expect(e3?.r).toBeGreaterThan(a3?.r ?? 99);`, replace that line with `expect(e3?.r).toBeCloseTo(nodeRadius(s.neighbours.get(E3)?.size ?? 0));`. Rename that test to `"records: objects are marked, pending records are flagged"`.

- [ ] **Step 2: Implement in `model.ts`.** Delete `atomFanRelations`, `ATOM_POINT_RADIUS`, `atomRadius` and the `atomNeighbours` map. Add:

```ts
/** Radius of a record without links, graph units. */
export const POINT_RADIUS = 2.6;

/**
 * One size rule for every record, objects included: the radius grows with the number of distinct neighbours over
 * any displayed link, «о чём» too. No links — a dot; growth is sublinear so hubs stay legible at Fit; the cap is
 * four dots. Kinds differ by family colour only.
 */
export function nodeRadius(neighbours: number) {
  return Math.min(4 * POINT_RADIUS, POINT_RADIUS + 1.2 * (Math.sqrt(1 + neighbours) - 1));
}
```

In `buildMap`, the loop over `g.nodes` no longer fills `atomNeighbours`. The edge loop keeps only `links.push`, `neighbours.get(src)?.add(dst)` and `neighbours.get(dst)?.add(src)`. In the node mapping, replace the `r:` expression with:

```ts
      r: nodeRadius(neighbours.get(n.ref)?.size ?? 0),
```

- [ ] **Step 3: No object ring, one sphere rule.** In `MapCanvas.tsx`, `drawNode`, delete the `if (n.object) { … }` block. In the pending ring, replace `paintRadius(r + (n.object ? 5 : 3), scale)` with `paintRadius(r + 3, scale)`. In `Map3D.tsx`, change the import to `import { POINT_RADIUS } from "./model";` and replace the `nodeVal` callback with:

```ts
      .nodeVal((node: object) => {
        // The library takes the cube root of nodeVal: the sphere's diameter follows the record's radius.
        return (node as N).r ** 3 / POINT_RADIUS;
      })
```

- [ ] **Step 4: Legend.** In `HomeMap.tsx`, delete the legend item `<li data-ring="object">…{t("home.l_object")}</li>`. In `home.css`, delete the rule `.legend li[data-ring="object"] i { border: 1px solid var(--map-ink); }`. Delete `"l_object"` from `home` in both `ru.json` and `en.json` (`src/i18n/keys.test.ts` checks both files have the same keys).

- [ ] **Step 5: Commit and check CI** (`web` job: `model.test.ts`, `MemoryMap.test.tsx`, `HomeMap.test.tsx`, `keys.test.ts`; mock e2e `map-colors.spec.ts`)

```bash
git add web/src/features/map web/src/features/home web/src/i18n
git commit -m "feat(map): one node size rule for atoms and objects from distinct neighbours"
git push
```

---

### Task 5: Paint the 2D map in batches

force-graph calls `nodeCanvasObject` once per record and fills each one separately. Each frame, `linkColor` builds a `color-mix(...)` string for every link. Every 800 ms the hover canvas strokes every link with its own colour. Links are not pointer targets in amemo, so that hover pass is wasted. This task fills records in one path per family and opacity, culls records outside the view, caches the five link colours, and gives links an empty hover paint.

**Files:**
- Create: `web/src/features/map/paint.ts`, `web/src/features/map/paint.test.ts`
- Modify: `web/src/features/map/MapCanvas.tsx`

- [ ] **Step 1: Failing test**

```ts
// web/src/features/map/paint.test.ts
import type { MapNode } from "./model";
import { type PaintContext, type PaintedNode, paintNodes, type PaintState } from "./paint";

class Recorder {
  fillStyle = "";
  strokeStyle = "";
  lineWidth = 1;
  globalAlpha = 1;
  arcs = 0;
  fills: string[] = [];
  strokes: string[] = [];
  beginPath() {}
  moveTo() {}
  arc() {
    this.arcs++;
  }
  fill() {
    this.fills.push(`${this.fillStyle} ${this.globalAlpha}`);
  }
  stroke() {
    this.strokes.push(this.strokeStyle);
  }
  setLineDash() {}
}

const node = (id: string, family: MapNode["family"], x: number, y: number, extra: Partial<MapNode> = {}): PaintedNode => ({
  id,
  label: id,
  kind: "note",
  family,
  status: "verified",
  pending: false,
  object: false,
  degree: 0,
  depth: 0,
  r: 2.6,
  x,
  y,
  ...extra,
});

const state = (over: Partial<PaintState> = {}): PaintState => ({
  model: { neighbours: new Map() },
  selected: null,
  dim: new Set(),
  colors: { ink: "ink", focus: "focus", fam: { source: "blue", work: "green", object: "amber" } },
  ...over,
});
const VIEW = { x0: 0, y0: 0, x1: 100, y1: 100 };
const paint = (nodes: PaintedNode[], s: PaintState) => {
  const ctx = new Recorder();
  paintNodes(ctx as unknown as PaintContext, nodes, 1, s, VIEW, new Map(), 0);
  return ctx;
};

test("one fill per family and opacity, whatever the number of records", () => {
  const families = ["source", "work", "object"] as const;
  const nodes = Array.from({ length: 900 }, (_, i) => node(`n${i}`, families[i % 3] ?? "work", i % 100, (i * 7) % 100));
  const ctx = paint(nodes, state());
  expect(ctx.arcs).toBe(900);
  expect(ctx.fills.sort()).toEqual(["amber 1", "blue 1", "green 1"]);
  expect(ctx.strokes).toEqual([]);
});

test("records outside the view and hidden records are not painted", () => {
  const nodes = [node("in", "work", 50, 50), node("out", "work", 400, 50), node("hidden", "work", 60, 60)];
  const ctx = paint(nodes, state({ hidden: new Set(["hidden"]) }));
  expect(ctx.arcs).toBe(1);
});

test("a selection fades records that are not its neighbours and rings the selected and the pending", () => {
  const nodes = [
    node("a", "work", 10, 10),
    node("b", "work", 20, 10),
    node("c", "work", 30, 10, { pending: true }),
  ];
  const ctx = paint(nodes, state({ selected: "a", model: { neighbours: new Map([["a", new Set(["b"])]]) } }));
  expect(ctx.fills.sort()).toEqual(["green 0.45", "green 1"]);
  expect(ctx.strokes).toEqual(["ink", "ink"]); // a's selection ring and c's pending ring
});
```

- [ ] **Step 2: Implement `paint.ts`**

```ts
// web/src/features/map/paint.ts
// Painting of the 2D memory map in batches: one fill per family and opacity, rings only for the few records that
// need one. force-graph fills every record separately; at 10 000 records that kept a moving map at 13.7 fps
// (benchmark, CI run 47935426708).
import type { Family, MapModel, MapNode } from "./model";

export type PaintedNode = MapNode & { x?: number; y?: number };
export type PaintContext = Pick<
  CanvasRenderingContext2D,
  | "beginPath"
  | "moveTo"
  | "arc"
  | "fill"
  | "stroke"
  | "setLineDash"
  | "fillStyle"
  | "strokeStyle"
  | "lineWidth"
  | "globalAlpha"
>;
export interface PaintState {
  model: Pick<MapModel, "neighbours">;
  selected: string | null;
  dim: ReadonlySet<string>;
  hidden?: ReadonlySet<string>;
  group?: { members: ReadonlySet<string> };
  colors: { ink: string; focus: string; fam: Record<Family, string> };
}
/** The visible part of the graph, graph units. */
export interface ViewBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** At overview scale the smallest point still spans two CSS pixels; glyphs, hit areas and labels share the floor. */
export const paintRadius = (r: number, scale: number) => r * Math.max(1, 0.4 / scale);
/** Room around a record for its rings and the flash of a new record, CSS pixels. */
const RING_ROOM = 16;
const TAU = Math.PI * 2;

export function paintNodes(
  ctx: PaintContext,
  nodes: Iterable<PaintedNode>,
  scale: number,
  s: PaintState,
  view: ViewBox,
  flashes: ReadonlyMap<string, number>,
  now: number,
) {
  const near = s.selected ? s.model.neighbours.get(s.selected) : undefined;
  const batches = new Map<string, { family: Family; alpha: number; dots: number[] }>();
  const rings: { n: PaintedNode; x: number; y: number; r: number; alpha: number }[] = [];
  const room = RING_ROOM / scale;
  for (const n of nodes) {
    const { x, y } = n;
    if (x == null || y == null || s.hidden?.has(n.id)) continue;
    const selected = n.id === s.selected;
    const r = selected ? n.r * 1.35 : n.r;
    const reach = paintRadius(r, scale) + room;
    if (x + reach < view.x0 || x - reach > view.x1 || y + reach < view.y0 || y - reach > view.y1) continue;
    const alpha = s.dim.has(n.id) ? 0.18 : s.selected && !selected && !near?.has(n.id) ? 0.45 : 1;
    const key = `${n.family}|${alpha}`;
    let batch = batches.get(key);
    if (!batch) {
      batch = { family: n.family, alpha, dots: [] };
      batches.set(key, batch);
    }
    batch.dots.push(x, y, paintRadius(r, scale));
    if (n.pending || selected || s.group?.members.has(n.id) || flashes.has(n.id)) rings.push({ n, x, y, r, alpha });
  }
  for (const { family, alpha, dots } of batches.values()) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = s.colors.fam[family];
    ctx.beginPath();
    for (let i = 0; i < dots.length; i += 3) {
      const x = dots[i] ?? 0;
      const y = dots[i + 1] ?? 0;
      const r = dots[i + 2] ?? 0;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }
  for (const { n, x, y, r, alpha } of rings) {
    ctx.globalAlpha = alpha;
    if (n.pending) {
      ctx.strokeStyle = s.colors.ink;
      ctx.lineWidth = 1.2 / scale;
      ctx.setLineDash([2 / scale, 2 / scale]);
      ctx.beginPath();
      ctx.arc(x, y, paintRadius(r + 3, scale), 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (s.group?.members.has(n.id)) {
      // group member: an accent ring outside the selection ring, the fill keeps its family colour
      ctx.globalAlpha = 1;
      ctx.strokeStyle = s.colors.focus;
      ctx.lineWidth = 2.4 / scale;
      ctx.beginPath();
      ctx.arc(x, y, paintRadius(r + 7, scale), 0, TAU);
      ctx.stroke();
    }
    if (n.id === s.selected) {
      ctx.strokeStyle = s.colors.ink;
      ctx.lineWidth = 2 / scale;
      ctx.beginPath();
      ctx.arc(x, y, paintRadius(r + 4, scale), 0, TAU);
      ctx.stroke();
    }
    const flash = flashes.get(n.id);
    if (flash != null) {
      const t = Math.min(1, (now - flash) / 600);
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = s.colors.fam[n.family];
      ctx.lineWidth = 2 / scale;
      ctx.beginPath();
      ctx.arc(x, y, paintRadius(r + 14 * t, scale), 0, TAU);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
```

- [ ] **Step 3: Use it in `MapCanvas.tsx`**

1. Import `import { paintNodes, paintRadius, type ViewBox } from "./paint";`. Delete the local `paintRadius` constant and the whole `drawNode` function.
2. Add a ref for cached link colours next to the other refs: `const linkStyle = useRef(linkStyles(props.colors));`, and an effect before the redraw effect:

```ts
  useEffect(() => {
    linkStyle.current = linkStyles(props.colors);
  }, [props.colors]);
```

3. In the force-graph set-up chain, replace `.nodeCanvasObject((n, ctx, scale) => drawNode(n, ctx, scale, live.current, flashes.current))` with:

```ts
      // records are painted in batches after the links (paint.ts); force-graph only keeps their hit areas
      .nodeCanvasObject(() => {})
      // links are not pointer targets: the hover canvas skips one stroke per link
      .linkPointerAreaPaint(() => {})
```

4. Replace the `linkColor` accessor with:

```ts
      .linkColor((l) => {
        const p = live.current;
        const style = linkStyle.current;
        const s = idOf(l.source);
        const t = idOf(l.target);
        if (p.dim.has(s) || p.dim.has(t)) return style.dim;
        if (p.group?.links.has(groupKey(s, t))) return style.group;
        if (p.selected && (s === p.selected || t === p.selected)) return style.selected;
        return p.selected ? style.quiet : style.base;
      })
```

5. Replace `.onRenderFramePost((ctx, scale) => drawLabels(ctx, scale, live.current, nodes.current, fit.current.zoom))` with:

```ts
      .onRenderFramePost((ctx, scale) => {
        paintNodes(ctx, nodes.current.values(), scale, live.current, viewBox(ctx), flashes.current, performance.now());
        drawLabels(ctx, scale, live.current, nodes.current, fit.current.zoom);
      })
```

6. Add the helpers at module level, next to `withAlpha`:

```ts
/** The visible part of the graph in graph units, from the canvas transform. */
function viewBox(ctx: CanvasRenderingContext2D): ViewBox {
  const m = ctx.getTransform().inverse();
  const a = m.transformPoint({ x: 0, y: 0 });
  const b = m.transformPoint({ x: ctx.canvas.width, y: ctx.canvas.height });
  return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
}

/** The five link colours, built once per theme instead of once per link and frame. */
function linkStyles(c: MapColors) {
  return {
    dim: withAlpha(c.muted, 0.08),
    group: withAlpha(c.focus, 0.9),
    selected: withAlpha(c.ink, 0.75),
    quiet: withAlpha(c.muted, 0.18),
    base: withAlpha(c.muted, 0.38),
  };
}
```

`MapCanvasProps` already carries `model`, `selected`, `dim`, `hidden`, `group` and `colors`, so `live.current` satisfies `PaintState`.

- [ ] **Step 4: Commit and check CI.** `web` job: `paint.test.ts`, plus mock e2e `map.spec.ts` (clicks, filters, dimming), `map-colors.spec.ts`, `map-history.spec.ts` and `context-menu.spec.ts`; all of them read the painted map. `web-service` job: the benchmark records `panFps` for 10 000 atoms. Compare it in the `map-benchmark` artifact with 13.7.

```bash
git add web/src/features/map/paint.ts web/src/features/map/paint.test.ts web/src/features/map/MapCanvas.tsx
git commit -m "perf(map): paint 2D records in batches and skip link hit areas"
git push
```

---

### Task 6: Live physics engine

A renderer-independent engine with an injected frame scheduler and clock, so Vitest can drive it frame by frame. It moves the records' own `x/y/z`. Records outside the drag scope are never simulation members: they act as fixed anchors for the springs that cross into the scope. This has the same effect as fixing them with `fx/fy`, but writes nothing to thousands of objects. The dragged record is pinned only while the library holds its `fx/fy`. After release it is free again.

**Files:**
- Create: `web/src/features/map/physics.ts`, `web/src/features/map/physics.test.ts`

- [ ] **Step 1: Failing tests**

```ts
// web/src/features/map/physics.test.ts
import { PLACE_SPACING } from "./layout";
import {
  forgetPositions,
  LIVE_ALL,
  LIVE_CAP,
  type LiveNode,
  LivePhysics,
  liveScope,
  recallPositions,
  rememberPositions,
  SETTLE_MS,
} from "./physics";

const at = (id: string, x: number, y: number): LiveNode => ({ id, x, y });

function rig(nodes: LiveNode[], links: [string, string][], reduced = false) {
  let clock = 0;
  let pending: (() => void) | null = null;
  const settled: number[] = [];
  const physics = new LivePhysics({
    dims: 2,
    reducedMotion: () => reduced,
    onStart: () => {},
    onFrame: () => {},
    onSettle: () => settled.push(clock),
    frame: (step) => {
      pending = step;
      return 1;
    },
    cancelFrame: () => {
      pending = null;
    },
    now: () => clock,
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const neighbours = new Map(nodes.map((n) => [n.id, new Set<string>()]));
  for (const [a, b] of links) {
    neighbours.get(a)?.add(b);
    neighbours.get(b)?.add(a);
  }
  physics.setGraph(
    byId,
    links.map(([source, target]) => ({ source, target, rest: PLACE_SPACING })),
    neighbours,
  );
  const frames = (count: number) => {
    let ran = 0;
    while (ran < count && pending) {
      const step = pending as () => void;
      pending = null;
      clock += 16;
      step();
      ran++;
    }
    return ran;
  };
  return { physics, byId, frames, settled, clock: () => clock };
}

const node = (r: ReturnType<typeof rig>, id: string) => r.byId.get(id) ?? at("missing", Number.NaN, Number.NaN);
const hold = (n: LiveNode, x: number, y: number) => {
  // what force-graph's drag handler does on every pointer move
  n.fx = x;
  n.fy = y;
  n.x = x;
  n.y = y;
};
const letGo = (n: LiveNode) => {
  n.fx = undefined;
  n.fy = undefined;
};
const filler = (count: number) => Array.from({ length: count }, (_, i) => at(`far${i}`, 1000 + 40 * i, 1000));

test("nothing moves until a record is dragged", () => {
  const r = rig([at("a", 0, 0), at("b", 18, 0)], [["a", "b"]]);
  expect(r.frames(100)).toBe(0);
  expect(r.physics.running).toBe(false);
  expect(node(r, "b")).toMatchObject({ x: 18, y: 0 });
});

test("a dragged record pulls its neighbour and pushes a record in the way", () => {
  const r = rig([at("a", 0, 0), at("b", 18, 0), at("c", 0, 3), ...filler(40)], [["a", "b"]]);
  r.physics.grab("a");
  expect(r.physics.running).toBe(true);
  expect(r.physics.scope).toBe(43); // a small map moves as a whole
  for (let i = 0; i < 30; i++) {
    hold(node(r, "a"), -40, 0);
    r.frames(1);
  }
  expect(node(r, "b").x ?? 0).toBeLessThan(0);
  expect(Math.hypot((node(r, "c").x ?? 0) - 0, (node(r, "c").y ?? 0) - 3)).toBeGreaterThan(2);
});

test("a released record is free and the map settles within SETTLE_MS, then stops", () => {
  const r = rig([at("a", 0, 0), at("b", 18, 0)], [["a", "b"]]);
  r.physics.grab("a");
  hold(node(r, "a"), -100, 0);
  r.frames(2);
  letGo(node(r, "a"));
  r.physics.release();
  const releasedAt = r.clock();
  const x = node(r, "a").x ?? 0;
  r.frames(5);
  expect(node(r, "a").x ?? 0).toBeGreaterThan(x); // the spring pulls it back towards b: not pinned
  r.frames(1000);
  expect(r.settled).toHaveLength(1);
  expect((r.settled[0] ?? Number.POSITIVE_INFINITY) - releasedAt).toBeLessThanOrEqual(SETTLE_MS + 16);
  expect(r.physics.running).toBe(false);
  expect(r.physics.scope).toBe(0);
  const rest = { ...node(r, "b") };
  expect(r.frames(100)).toBe(0);
  expect(node(r, "b")).toEqual(rest);
});

test("on a large map only the dragged record and two hops move; the rest stays exactly in place", () => {
  const chain = Array.from({ length: LIVE_ALL + 100 }, (_, i) => at(`n${i}`, PLACE_SPACING * i, 0));
  const links = chain.slice(1).map((n, i): [string, string] => [`n${i}`, n.id]);
  const r = rig(chain, links);
  r.physics.grab("n0");
  expect(r.physics.scope).toBe(3);
  for (let i = 0; i < 20; i++) {
    hold(node(r, "n0"), -40, 0);
    r.frames(1);
  }
  expect(node(r, "n1").x ?? 0).toBeLessThan(PLACE_SPACING);
  expect(node(r, "n3")).toMatchObject({ x: 3 * PLACE_SPACING, y: 0 });
  expect(node(r, "n10")).toMatchObject({ x: 10 * PLACE_SPACING, y: 0 });
});

test("with reduced motion nothing animates: the map relaxes at once on release", () => {
  const r = rig([at("a", 0, 0), at("b", 18, 0)], [["a", "b"]], true);
  r.physics.grab("a");
  hold(node(r, "a"), -60, 0);
  expect(r.frames(10)).toBe(0);
  expect(node(r, "b").x).toBe(18);
  letGo(node(r, "a"));
  r.physics.release();
  expect(r.settled).toHaveLength(1);
  expect(r.physics.running).toBe(false);
  expect(node(r, "b").x ?? 0).toBeLessThan(18);
});

test("the drag scope: all records on small maps, two hops capped on large ones", () => {
  const ring = new Map([["a", new Set(["b"])], ["b", new Set(["a", "c"])], ["c", new Set(["b", "d"])], ["d", new Set(["c"])]]);
  expect(liveScope(ring, "a", LIVE_ALL)).toBeNull();
  expect(liveScope(ring, "a", LIVE_ALL + 1)).toEqual(new Set(["a", "b", "c"]));
  const hub = new Map<string, Set<string>>([["hub", new Set()]]);
  for (let i = 0; i < 2000; i++) {
    hub.get("hub")?.add(`leaf${i}`);
    hub.set(`leaf${i}`, new Set(["hub"]));
  }
  const scope = liveScope(hub, "hub", 2001);
  expect(scope?.size).toBe(LIVE_CAP);
  expect(scope?.has("hub")).toBe(true);
});

test("a settled map's positions come back for the same map in this session only", () => {
  forgetPositions();
  rememberPositions("2d|overview", [at("a", 5, 6), at("b", 7, 8)]);
  const fresh: LiveNode[] = [{ id: "a" }, { id: "b", x: 1, y: 1 }, { id: "c" }];
  recallPositions("2d|overview", fresh);
  expect(fresh).toEqual([
    { id: "a", x: 5, y: 6, vx: 0, vy: 0 },
    { id: "b", x: 1, y: 1 },
    { id: "c" },
  ]);
  const other: LiveNode[] = [{ id: "a" }];
  recallPositions("3d|overview", other);
  expect(other).toEqual([{ id: "a" }]);
  forgetPositions();
});
```

- [ ] **Step 2: Implement `physics.ts`**

```ts
// web/src/features/map/physics.ts
// Live physics of the memory map (spec 2026-12-08, part 3). At rest the map keeps the placement from placeMap and
// nothing moves. Dragging a record turns forces on: link springs at their placed lengths, short-range repulsion and a
// weak centring of the moving records. Neighbours follow, others give way. After release the map settles within
// SETTLE_MS and stops. With reduced motion the map relaxes in one go on release. Positions live until the page is
// reloaded (rememberPositions / recallPositions).
import { PLACE_SPACING } from "./layout";

export interface LiveNode {
  id: string;
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  fx?: number;
  fy?: number;
  fz?: number;
}
export interface LiveLink {
  source: string | { id: string };
  target: string | { id: string };
  /** Spring length: the placed distance (layout.ts restLength). */
  rest?: number;
}

/** Up to this many records the whole map moves with a drag. */
export const LIVE_ALL = 400;
/** On larger maps only the dragged record and its neighbours within two links move, at most this many. */
export const LIVE_CAP = 600;
/** A released map stops at the latest this long after release. */
export const SETTLE_MS = 1500;

const DRAG_ALPHA = 0.3;
const ALPHA_MIN = 0.005;
/** 0.3 → 0.005 in about 90 frames: 1.5 s at 60 fps. */
const ALPHA_DECAY = 0.045;
const VELOCITY_DECAY = 0.4;
/** Repulsion between moving records, as d3's many-body force with strength −30, cut at three link lengths. */
const CHARGE = 30;
const CHARGE_RANGE2 = (3 * PLACE_SPACING) ** 2;
/** Share of the drift of the moving records' common centre undone per frame: a shift, never a squeeze. */
const CENTRING = 0.1;
const RELAX_TICKS = 300;

const idOf = (end: string | { id: string }) => (typeof end === "string" ? end : end.id);

/** Records that move with a drag of `id`: null — all of them (small map); otherwise `id` and two hops, breadth first. */
export function liveScope(
  neighbours: ReadonlyMap<string, ReadonlySet<string>>,
  id: string,
  total: number,
): Set<string> | null {
  if (total <= LIVE_ALL) return null;
  const out = new Set([id]);
  let ring = [id];
  for (let hop = 0; hop < 2; hop++) {
    const next: string[] = [];
    for (const from of ring)
      for (const n of neighbours.get(from) ?? []) {
        if (out.has(n)) continue;
        if (out.size >= LIVE_CAP) return out;
        out.add(n);
        next.push(n);
      }
    ring = next;
  }
  return out;
}

interface Spring {
  a: LiveNode;
  b: LiveNode;
  rest: number;
  k: number;
  bias: number;
  moveA: boolean;
  moveB: boolean;
}

export interface LiveOptions {
  dims: 2 | 3;
  reducedMotion: () => boolean;
  /** Forces start: the renderer keeps its library's engine idle and repaints every frame. */
  onStart: () => void;
  /** After each simulation step while the map moves. */
  onFrame: () => void;
  /** The map came to rest; `all` holds every record of the map with its final position. */
  onSettle: (all: Iterable<LiveNode>) => void;
  frame?: (step: () => void) => number;
  cancelFrame?: (handle: number) => void;
  now?: () => number;
}

export class LivePhysics {
  private readonly o: LiveOptions;
  private readonly frame: (step: () => void) => number;
  private readonly cancelFrame: (handle: number) => void;
  private readonly now: () => number;
  private nodes: ReadonlyMap<string, LiveNode> = new Map();
  private links: readonly LiveLink[] = [];
  private neighbours: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  private members: LiveNode[] = [];
  private springs: Spring[] = [];
  /** The record the drag started from: centring leaves it out, so its release does not jolt the rest. */
  private held: string | null = null;
  private centre = { x: 0, y: 0, z: 0 };
  private alpha = 0;
  private target = 0;
  private grabbed: string | null = null;
  private releasedAt = 0;
  private handle: number | null = null;

  constructor(options: LiveOptions) {
    this.o = options;
    this.frame = options.frame ?? ((step) => requestAnimationFrame(step));
    this.cancelFrame = options.cancelFrame ?? ((handle) => cancelAnimationFrame(handle));
    this.now = options.now ?? (() => performance.now());
  }

  /** Forces are on: a record is held or the map is still settling. */
  get running() {
    return this.grabbed !== null || this.handle !== null;
  }

  /** Records that move with the current drag; 0 at rest. */
  get scope() {
    return this.members.length;
  }

  /** New data for the same renderer. A moving map comes to rest first. */
  setGraph(
    nodes: ReadonlyMap<string, LiveNode>,
    links: readonly LiveLink[],
    neighbours: ReadonlyMap<string, ReadonlySet<string>>,
  ) {
    if (this.running) this.settle();
    this.nodes = nodes;
    this.links = links;
    this.neighbours = neighbours;
  }

  /** The pointer drags `id`. Called on every drag event; only the first one of a gesture starts the forces. */
  grab(id: string) {
    if (this.grabbed === id || !this.nodes.has(id)) return;
    this.grabbed = id;
    this.enter(id);
    this.target = DRAG_ALPHA;
    this.alpha = Math.max(this.alpha, DRAG_ALPHA);
    this.o.onStart();
    if (!this.o.reducedMotion()) this.schedule();
  }

  /** The pointer let go. The library has already cleared the record's fx/fy: it is free again. */
  release() {
    if (this.grabbed === null) return;
    this.grabbed = null;
    this.target = 0;
    this.releasedAt = this.now();
    if (!this.o.reducedMotion()) return;
    if (this.handle !== null) this.cancelFrame(this.handle);
    this.handle = null;
    for (let i = 0; i < RELAX_TICKS && this.alpha >= ALPHA_MIN; i++) this.step();
    this.settle();
  }

  /** Unmount: stop without remembering positions. */
  stop() {
    if (this.handle !== null) this.cancelFrame(this.handle);
    this.handle = null;
    this.grabbed = null;
    this.held = null;
    this.members = [];
    this.springs = [];
    this.alpha = 0;
    this.target = 0;
  }

  /** One simulation step (velocity Verlet with decay, as d3-force). */
  step() {
    const three = this.o.dims === 3;
    this.alpha += (this.target - this.alpha) * ALPHA_DECAY;
    const alpha = this.alpha;
    for (const s of this.springs) {
      const { a, b } = s;
      const dx = (b.x ?? 0) + (b.vx ?? 0) - (a.x ?? 0) - (a.vx ?? 0);
      const dy = (b.y ?? 0) + (b.vy ?? 0) - (a.y ?? 0) - (a.vy ?? 0);
      const dz = three ? (b.z ?? 0) + (b.vz ?? 0) - (a.z ?? 0) - (a.vz ?? 0) : 0;
      const length = Math.hypot(dx, dy, dz) || 1e-6;
      const f = ((length - s.rest) / length) * alpha * s.k;
      if (s.moveB) {
        const w = f * (s.moveA ? s.bias : 1);
        b.vx = (b.vx ?? 0) - dx * w;
        b.vy = (b.vy ?? 0) - dy * w;
        if (three) b.vz = (b.vz ?? 0) - dz * w;
      }
      if (s.moveA) {
        const w = f * (s.moveB ? 1 - s.bias : 1);
        a.vx = (a.vx ?? 0) + dx * w;
        a.vy = (a.vy ?? 0) + dy * w;
        if (three) a.vz = (a.vz ?? 0) + dz * w;
      }
    }
    const m = this.members;
    for (let i = 0; i < m.length; i++) {
      const p = m[i] as LiveNode;
      for (let j = i + 1; j < m.length; j++) {
        const q = m[j] as LiveNode;
        let dx = (q.x ?? 0) - (p.x ?? 0);
        let dy = (q.y ?? 0) - (p.y ?? 0);
        const dz = three ? (q.z ?? 0) - (p.z ?? 0) : 0;
        let d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > CHARGE_RANGE2) continue;
        if (d2 < 1) {
          // two records on one spot: part them along a fixed direction, so the result does not depend on timing
          dx = p.id < q.id ? 1 : -1;
          dy = 0;
          d2 = 1;
        }
        const w = (CHARGE * alpha) / d2;
        p.vx = (p.vx ?? 0) - dx * w;
        p.vy = (p.vy ?? 0) - dy * w;
        q.vx = (q.vx ?? 0) + dx * w;
        q.vy = (q.vy ?? 0) + dy * w;
        if (three) {
          p.vz = (p.vz ?? 0) - dz * w;
          q.vz = (q.vz ?? 0) + dz * w;
        }
      }
    }
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let free = 0;
    for (const n of m) {
      if (n.id === this.held) continue;
      cx += n.x ?? 0;
      cy += n.y ?? 0;
      cz += n.z ?? 0;
      free++;
    }
    if (free) {
      const sx = (this.centre.x - cx / free) * CENTRING;
      const sy = (this.centre.y - cy / free) * CENTRING;
      const sz = three ? (this.centre.z - cz / free) * CENTRING : 0;
      for (const n of m) {
        if (n.id === this.held) continue;
        n.x = (n.x ?? 0) + sx;
        n.y = (n.y ?? 0) + sy;
        if (three) n.z = (n.z ?? 0) + sz;
      }
    }
    const keep = 1 - VELOCITY_DECAY;
    for (const n of m) {
      if (n.fx != null) {
        n.x = n.fx;
        n.vx = 0;
      } else {
        n.vx = (n.vx ?? 0) * keep;
        n.x = (n.x ?? 0) + n.vx;
      }
      if (n.fy != null) {
        n.y = n.fy;
        n.vy = 0;
      } else {
        n.vy = (n.vy ?? 0) * keep;
        n.y = (n.y ?? 0) + n.vy;
      }
      if (!three) continue;
      if (n.fz != null) {
        n.z = n.fz;
        n.vz = 0;
      } else {
        n.vz = (n.vz ?? 0) * keep;
        n.z = (n.z ?? 0) + n.vz;
      }
    }
  }

  private schedule() {
    if (this.handle !== null) return;
    this.handle = this.frame(() => {
      this.handle = null;
      this.step();
      this.o.onFrame();
      const done =
        this.grabbed === null && (this.alpha < ALPHA_MIN || this.now() - this.releasedAt > SETTLE_MS);
      if (done) this.settle();
      else this.schedule();
    });
  }

  private settle() {
    this.stop();
    this.o.onSettle(this.nodes.values());
  }

  private enter(id: string) {
    const scope = liveScope(this.neighbours, id, this.nodes.size);
    this.members = [];
    for (const key of scope ?? this.nodes.keys()) {
      const n = this.nodes.get(key);
      if (n?.x == null || n.y == null) continue;
      n.vx = 0;
      n.vy = 0;
      if (this.o.dims === 3) n.vz = 0;
      this.members.push(n);
    }
    const inside = new Set(this.members);
    const count = new Map<LiveNode, number>();
    const ends: [LiveNode, LiveNode, number][] = [];
    for (const l of this.links) {
      const a = this.nodes.get(idOf(l.source));
      const b = this.nodes.get(idOf(l.target));
      if (!a || !b || a === b || a.x == null || b.x == null) continue;
      if (!inside.has(a) && !inside.has(b)) continue;
      ends.push([a, b, l.rest ?? PLACE_SPACING]);
      count.set(a, (count.get(a) ?? 0) + 1);
      count.set(b, (count.get(b) ?? 0) + 1);
    }
    this.springs = ends.map(([a, b, rest]) => {
      const ca = count.get(a) ?? 1;
      const cb = count.get(b) ?? 1;
      return { a, b, rest, k: 1 / Math.min(ca, cb), bias: ca / (ca + cb), moveA: inside.has(a), moveB: inside.has(b) };
    });
    this.held = id;
    let x = 0;
    let y = 0;
    let z = 0;
    let free = 0;
    for (const n of this.members) {
      if (n.id === id) continue;
      x += n.x ?? 0;
      y += n.y ?? 0;
      z += n.z ?? 0;
      free++;
    }
    const k = Math.max(1, free);
    this.centre = { x: x / k, y: y / k, z: z / k };
  }
}

type Point = { x: number; y: number; z?: number };
const session = new Map<string, Map<string, Point>>();

/** Keep every record's position of a settled map until the page reloads. `key` names the view and the map. */
export function rememberPositions(key: string, nodes: Iterable<LiveNode>) {
  const points = new Map<string, Point>();
  for (const n of nodes) if (n.x != null && n.y != null) points.set(n.id, { x: n.x, y: n.y, z: n.z });
  session.set(key, points);
}

/** Records without a position take the place they had when this map last settled in this session. */
export function recallPositions(key: string, nodes: Iterable<LiveNode>) {
  const points = session.get(key);
  if (!points) return;
  for (const n of nodes) {
    const p = n.x == null ? points.get(n.id) : undefined;
    if (!p) continue;
    n.x = p.x;
    n.y = p.y;
    n.vx = 0;
    n.vy = 0;
    if (p.z != null) {
      n.z = p.z;
      n.vz = 0;
    }
  }
}

/** Tests only. */
export function forgetPositions() {
  session.clear();
}
```

The spring step matches d3's link force: `bias` is the source's share of the two degrees, so the end with fewer links moves more. Remembering all records, not only the moved ones, matters for `fillPositions`. It shifts new records by the mean offset of the kept ones, and a partial set would drag the whole remounted map along with the moved records.

- [ ] **Step 3: Commit and check CI** (`web` job: `physics.test.ts`, lint, typecheck)

```bash
git add web/src/features/map/physics.ts web/src/features/map/physics.test.ts
git commit -m "feat(map): add a live physics engine that runs only while a record is dragged"
git push
```

---

### Task 7: Live physics in the 2D map

**Files:**
- Modify: `web/src/features/map/MapCanvas.tsx`, `web/src/features/map/MemoryMap.tsx`, `web/e2e/map.spec.ts`, `web/src/vite-env.d.ts` (comment), `README.md`, `README.ru.md`

- [ ] **Step 1: Failing browser tests** in `web/e2e/map.spec.ts` (top level, Russian profile). Next to the existing `Handle` type add:

```ts
type Point3 = { x: number; y: number; z: number };
type LiveHandle = Handle & {
  positions: (ids: string[]) => Record<string, { x: number; y: number }>;
  world: (ids: string[]) => Record<string, Point3>;
  live: () => { running: boolean; scope: number };
};
const mapHandle = (page: Page) => ({
  world: (ids: string[]) =>
    page.evaluate((i) => (window as unknown as { __amemoMap: LiveHandle }).__amemoMap.world(i), ids),
  live: () => page.evaluate(() => (window as unknown as { __amemoMap: LiveHandle }).__amemoMap.live()),
});
const pointOf = (w: Record<string, Point3>, id: string) => w[id] ?? { x: Number.NaN, y: Number.NaN, z: Number.NaN };
const shift = (a: Point3, b: Point3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
```

```ts
test("перетаскивание: соседи идут следом, карта успокаивается и помнит место до конца сеанса", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "перетаскивание записи — жест указателем");
  await page.goto("./?view=map");
  const from = await placedNode(page, A3);
  const map = mapHandle(page);
  const before = await map.world([A3, E3]);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 40, { steps: 12 });
  expect((await map.live()).running).toBe(true);
  await page.mouse.up();
  const released = Date.now();
  await expect.poll(async () => (await map.live()).running, { timeout: 5000, intervals: [50] }).toBe(false);
  expect(Date.now() - released).toBeLessThan(2500);
  const after = await map.world([A3, E3]);
  expect(shift(pointOf(after, A3), pointOf(before, A3))).toBeGreaterThan(10);
  expect(shift(pointOf(after, E3), pointOf(before, E3))).toBeGreaterThan(1);
  await page.waitForTimeout(500);
  expect(await map.world([A3, E3])).toEqual(after); // at rest nothing drifts
  // inside the app the moved place survives leaving the map and coming back
  const p = await placedNode(page, A3);
  await page.mouse.click(p.x, p.y);
  await page.getByRole("region", { name: "Выбранный атом" }).getByRole("link", { name: "Открыть" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.goBack();
  await expect.poll(async () => pointOf(await map.world([A3]), A3).x).toBe(pointOf(after, A3).x);
  // a reload starts a new session: the computed placement again
  await page.reload();
  await placedNode(page, A3);
  expect(pointOf(await map.world([A3]), A3)).toEqual(pointOf(before, A3));
});

test("при уменьшении движения карта перестраивается без анимации", async ({ page, isMobile }) => {
  test.skip(isMobile, "перетаскивание записи — жест указателем");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("./?view=map");
  const from = await placedNode(page, A3);
  const map = mapHandle(page);
  const before = await map.world([E3]);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 90, from.y + 40, { steps: 12 });
  expect(await map.world([E3])).toEqual(before); // no frames of motion while held
  await page.mouse.up();
  expect((await map.live()).running).toBe(false);
  expect(shift(pointOf(await map.world([E3]), E3), pointOf(before, E3))).toBeGreaterThan(1);
});
```

`A3` and `E3` are linked in the mock overview (`model.test.ts` asserts `s.neighbours.get(A3)?.has(E3)`).

- [ ] **Step 2: Wire the engine into `MapCanvas.tsx`**

1. Imports: `import { LivePhysics, recallPositions, rememberPositions } from "./physics";`
2. `MapCanvasProps` gains `/** Names this map for positions kept until reload (physics.ts). */ sessionKey: string;`. `MapCanvasApi` gains:

```ts
  world: (ids: string[]) => Map<string, { x: number; y: number; z: number }>;
  live: () => { running: boolean; scope: number };
```

3. Next to the other refs: `const physics = useRef<LivePhysics | null>(null);`
4. In the set-up effect, right after `fg.current = g;`:

```ts
    // Live physics (physics.ts) runs from the first drag event until the map settles. force-graph's own engine stays
    // idle on full loads (warmupTicks 0, cooldownTicks 0): the map opens at rest where placeMap put it.
    const engine = new LivePhysics({
      dims: 2,
      reducedMotion: () => live.current.reducedMotion,
      onStart: () => {
        // a new record's flash may still run the library's link-only engine: stop it, one engine moves records
        g.cooldownTicks(0).autoPauseRedraw(false);
      },
      onFrame: () => {},
      onSettle: (all) => {
        rememberPositions(`2d|${live.current.sessionKey}`, all);
        g.autoPauseRedraw(false);
        setTimeout(() => {
          if (fg.current === g) g.autoPauseRedraw(true);
        }, 50);
      },
    });
    physics.current = engine;
```

5. Replace the existing `.onNodeDragEnd((n) => { n.fx = undefined; n.fy = undefined; })` with:

```ts
      .onNodeDrag((n) => {
        touched.current = true; // a moved map is not refitted when it settles
        engine.grab(n.id);
      })
      .onNodeDragEnd((n) => {
        n.fx = undefined;
        n.fy = undefined;
        engine.release();
      })
```

6. In the effect's cleanup, before `g._destructor();`: `engine.stop(); physics.current = null;`
7. In the data effect, right before the line `if (!incremental && [...next.values()].some((n) => n.x == null))`, add:

```ts
    // records of a map that already settled in this session come back where they were left
    if (!incremental) recallPositions(`2d|${props.sessionKey}`, next.values());
```

Replace the `g.graphData({...})` call with:

```ts
    const links = props.model.links.map((l) => ({
      ...l,
      rest: restLength(next.get(l.source), next.get(l.target)),
    }));
    g.graphData({ nodes: [...next.values()], links });
    physics.current?.setGraph(next, links, props.model.neighbours);
```

Change the effect's dependency list to `[props.model, props.reducedMotion, props.sessionKey]`.
8. In `useImperativeHandle`, add:

```ts
    world(ids) {
      const points = new Map<string, { x: number; y: number; z: number }>();
      for (const id of ids) {
        const n = nodes.current.get(id);
        if (n?.x != null && n.y != null) points.set(id, { x: n.x, y: n.y, z: 0 });
      }
      return points;
    },
    live() {
      return { running: physics.current?.running ?? false, scope: physics.current?.scope ?? 0 };
    },
```

Keep `g.d3Force("charge", null).d3Force("center", null)` and the link `distance` set-up unchanged. They now serve only the new-record flash path, which still uses the library's engine with link springs.

- [ ] **Step 3: `MemoryMap.tsx`**

1. Before `const body = …`:

```ts
  // Names the map for positions kept until reload: overview with its filters, or a neighbourhood with its depth.
  const sessionKey = JSON.stringify([
    props.centerRef ?? null,
    props.centerRef ? depth : null,
    props.project ?? null,
    props.centerRef ? null : (props.scope ?? null),
  ]);
```

2. Pass `sessionKey={sessionKey}` to both `<MapCanvas>` and `<Map3D>`.
3. `const canvas3D = useRef<Pick<MapCanvasApi, "fit" | "positions" | "view" | "world" | "live">>(null);`
4. In the e2e handle object (`window.__amemoMap`) add:

```ts
      world: (ids: string[]) => Object.fromEntries(renderer.current?.world(ids) ?? []),
      live: () => renderer.current?.live() ?? { running: false, scope: 0 },
```

5. `web/src/vite-env.d.ts`: the comment reads `exposes window.__amemoMap (never set in releases)`. Task 1 already renamed the hook; check the wording.
6. `Map3D.tsx` must satisfy the wider ref type now. Its props already include `sessionKey` through `Omit<MapCanvasProps, …>`; leave it unused until Task 8. Change the `ref` prop type to `Ref<Pick<MapCanvasApi, "fit" | "positions" | "view" | "world" | "live">>` and add to its `useImperativeHandle` object:

```ts
      world(ids) {
        const points = new Map<string, { x: number; y: number; z: number }>();
        for (const id of ids) {
          const n = nodes.current.get(id);
          if (n?.x != null && n.y != null) points.set(id, { x: n.x, y: n.y, z: n.z ?? 0 });
        }
        return points;
      },
      live() {
        return { running: false, scope: 0 }; // Task 8 gives 3D its live physics
      },
```

- [ ] **Step 4: README.** Append to the memory-map bullet in `README.md`: ` Drag a record and its neighbours follow; the map settles within two seconds.` Append to the bullet in `README.ru.md`: ` Перетащите запись — соседи потянутся следом, карта успокоится за пару секунд.`

- [ ] **Step 5: Commit and check CI** (`web` job: the new tests in mock e2e `map.spec.ts` on `desktop`, the whole `map*.spec.ts` set, `context-menu.spec.ts`, typecheck)

```bash
git add web/src/features/map web/e2e/map.spec.ts web/src/vite-env.d.ts README.md README.ru.md
git commit -m "feat(map): neighbours follow a dragged record in 2D and the map settles"
git push
```

---

### Task 8: Live physics in the 3D map

3d-force-graph moves spheres and links only inside its `layoutTick`, which runs while its engine is "running". With `cooldownTicks(0)`, `d3ReheatSimulation()` marks the engine running, and the next frame's `layoutTick` stops it before ticking. That `layoutTick` still copies every node's `x/y/z` to its sphere and link. `three-forcegraph.mjs` updates positions after the stop/tick branch. So a reheat after each engine step repaints the 3D map without ever running the library's forces.

**Files:**
- Modify: `web/src/features/map/Map3D.tsx`, `web/e2e/map.spec.ts`

- [ ] **Step 1: Failing browser test** (`web/e2e/map.spec.ts`, after the 2D drag test)

```ts
test("3D: перетаскивание тянет соседа, карта успокаивается", async ({ page, isMobile }) => {
  test.skip(isMobile, "перетаскивание записи — жест указателем");
  await page.goto("./?view=map");
  const app = page.getByRole("application");
  await app.getByRole("button", { name: "3D", exact: true }).click();
  const canvas = app.locator("canvas[data-engine]").first();
  await expect(canvas).toBeVisible();
  const map = mapHandle(page);
  const screenOf = async () =>
    (
      await page.evaluate(
        (id) => (window as unknown as { __amemoMap: LiveHandle }).__amemoMap.positions([id]),
        A3,
      )
    )[A3];
  // the first fit eases the camera: wait until the record stands still on screen
  let p = await screenOf();
  for (let k = 0; k < 20; k++) {
    await page.waitForTimeout(250);
    const q = await screenOf();
    if (p && q && Math.hypot(q.x - p.x, q.y - p.y) < 0.5) break;
    p = q;
  }
  const box = await canvas.boundingBox();
  if (!p || !box) throw new Error("the 3D map shows no record to drag");
  const before = await map.world([A3, E3]);
  await page.mouse.move(box.x + p.x, box.y + p.y);
  await page.mouse.down();
  await page.mouse.move(box.x + p.x + 60, box.y + p.y + 30, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await map.live()).running, { timeout: 5000, intervals: [50] }).toBe(false);
  const after = await map.world([A3, E3]);
  expect(shift(pointOf(after, A3), pointOf(before, A3))).toBeGreaterThan(1);
  expect(shift(pointOf(after, E3), pointOf(before, E3))).toBeGreaterThan(0.5);
});
```

- [ ] **Step 2: Wire the engine into `Map3D.tsx`**

1. Imports: `import { LivePhysics, recallPositions, rememberPositions } from "./physics";`
2. (The `ref` type and `world` came in Task 7.)
3. Next to the other refs: `const physics = useRef<LivePhysics | null>(null);`
4. In the set-up effect, after `g.current = fg;`:

```ts
    // Live physics (physics.ts). The library's engine stays idle (cooldownTicks 0); a reheat only makes its next
    // frame copy node coordinates to the spheres and links.
    const engine = new LivePhysics({
      dims: 3,
      reducedMotion: () => live.current.reducedMotion,
      onStart: () => fg.cooldownTicks(0),
      onFrame: () => fg.d3ReheatSimulation(),
      onSettle: (all) => {
        fg.d3ReheatSimulation();
        rememberPositions(`3d|${live.current.sessionKey}`, all);
      },
    });
    physics.current = engine;
    fg.onNodeDrag((n: object) => engine.grab((n as N).id)).onNodeDragEnd(() => engine.release());
```

In the cleanup, before `fg._destructor();`: `engine.stop(); physics.current = null;`. The capture-phase `pointerdown` listener (`takeCamera`) already marks the camera as the user's, so `onEngineStop` (called on every reheat) does not refit the view.
5. In the data effect, after building `graphNodes` and before `if (graphNodes.some(…))`, add:

```ts
    recallPositions(`3d|${p.sessionKey}`, graphNodes);
```

Replace the `fg.graphData({...})` call with:

```ts
    const links = p.model.links.map((l) => ({
      ...l,
      rest: restLength(nodes.current.get(l.source), nodes.current.get(l.target)),
    }));
    fg.graphData({ nodes: graphNodes, links });
    physics.current?.setGraph(nodes.current, links, p.model.neighbours);
```

Dependencies: `[p.model, p.sessionKey]`.
6. In `useImperativeHandle`, replace the placeholder `live` from Task 7 (the dependency list stays `[fitGraph]`):

```ts
      live() {
        return { running: physics.current?.running ?? false, scope: physics.current?.scope ?? 0 };
      },
```

- [ ] **Step 3: Commit and check CI** (`web` job: `map.spec.ts` 3D drag on `desktop`; `map-framing.spec.ts` «untouched 3D Home paints the full layout at rest from its first frame» shows the 3D map still opens at rest; `map-keyboard.spec.ts` orbit test; `web-service` job: `graph-author-scope.spec.ts` «3D keeps the same world positions for visible stars in Mine», which Task 1 renamed to «… visible nodes in Mine»)

```bash
git add web/src/features/map/Map3D.tsx web/e2e/map.spec.ts
git commit -m "feat(map): live physics in the 3D map"
git push
```

---

### Task 9: Benchmark the drag at 1138 and 10 000 atoms

**Files:**
- Modify: `web/bench/map.spec.ts`

The seed (`tools/seed_map_benchmark.py`) builds clusters of fifty around hubs `i // 50 * 50`, a cycle `i → i+1` and chords `i → i+13`. Record 0 is the first hub. Record 1 is its neighbour. Record 500 is more than two links away (cluster 10).

- [ ] **Step 1: Extend the handle type** (after Task 1 it is `MapHandle`):

```ts
type MapHandle = {
  screen(id: string): { x: number; y: number } | null;
  count(): number;
  world(ids: string[]): Record<string, { x: number; y: number; z: number }>;
  live(): { running: boolean; scope: number };
};
```

and add after `const first = …`:

```ts
const atom = (i: number) => `atm:01990000-0000-7000-8001-${i.toString(16).padStart(12, "0")}`;
const neighbour = atom(1);
const far = atom(500);
```

- [ ] **Step 2: Add the test** after the first test:

```ts
test("dragging a record moves its neighbours at 30 frames per second", async ({ page }) => {
  await page.goto("./?view=map");
  await page.waitForFunction(
    ({ nodes, first }) => {
      const map = (window as WindowWithMap).__amemoMap;
      return map?.count() === nodes && map.screen(first);
    },
    { nodes, first },
    { timeout: 100_000 },
  );
  await page.waitForTimeout(1500); // the first fit eases for 400 ms
  const at = await page.evaluate((id) => (window as WindowWithMap).__amemoMap?.screen(id) ?? null, first);
  if (!at) throw Error("the dragged record has no screen position");
  const world = (ids: string[]) =>
    page.evaluate((i) => (window as WindowWithMap).__amemoMap?.world(i) ?? {}, ids);
  const before = await world([neighbour, far]);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  const drag = await page.evaluate(
    async ({ first, at }) => {
      const map = (window as WindowWithMap).__amemoMap;
      let previous = map?.screen(first);
      let moved = 0;
      let scope = 0;
      const intervals: number[] = [];
      let last = await new Promise<number>((r) => requestAnimationFrame(r));
      const start = last;
      let frames = 0;
      while (last - start < 3000) {
        frames++;
        const t = frames / 30;
        // d3-drag listens on the window after mousedown, as d3-zoom does in the pan test above
        window.dispatchEvent(
          new MouseEvent("mousemove", {
            view: window,
            bubbles: true,
            cancelable: true,
            buttons: 1,
            clientX: at.x + 80 * Math.sin(t),
            clientY: at.y + 40 * Math.sin(2 * t),
          }),
        );
        const next = await new Promise<number>((r) => requestAnimationFrame(r));
        const position = map?.screen(first);
        if (position && previous && Math.hypot(position.x - previous.x, position.y - previous.y) > 0.01) moved++;
        previous = position;
        scope = Math.max(scope, map?.live().scope ?? 0);
        intervals.push(next - last);
        last = next;
      }
      return { movedFrames: moved, fps: (1000 * moved) / (last - start), scope, intervals };
    },
    { first, at },
  );
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => (window as WindowWithMap).__amemoMap?.live().running), { timeout: 5000 })
    .toBe(false);
  const after = await world([neighbour, far]);
  const shift = (id: string) => {
    const a = after[id];
    const b = before[id];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : Number.NaN;
  };
  const metrics = { nodes, dragFps: drag.fps, scope: drag.scope, neighbourShift: shift(neighbour), drag };
  mkdirSync("benchmark-results", { recursive: true });
  writeFileSync(`benchmark-results/drag-${nodes}.json`, JSON.stringify(metrics, null, 2));
  console.log(`${nodes} atoms: drag ${drag.fps.toFixed(1)} fps, ${drag.scope} records moving`);
  expect(shift(neighbour)).toBeGreaterThan(1);
  expect(shift(far)).toBe(0);
  expect(drag.scope).toBeGreaterThan(1);
  expect(drag.scope).toBeLessThanOrEqual(600); // LIVE_CAP: two hops around the hub, not the whole map
  expect(drag.fps).toBeGreaterThanOrEqual(30);
});
```

- [ ] **Step 3: Commit and check CI** (`web-service` job, step «Measure capture, local search and a moving map on isolated databases»; the `map-benchmark` artifact gains `drag-1138.json` and `drag-10000.json`)

```bash
git add web/bench/map.spec.ts
git commit -m "test(bench): measure frames per second while dragging a record on 1138 and 10000 atoms"
git push
```

**Checkpoint.** If `drag.fps` stays below 30 at 10 000 atoms, stop and report both numbers (`dragFps`, `panFps`, interval list) to the owner. Do not lower the threshold, and do not drop the 10 000 case.

---

### Task 10: Statistics over the map, in plain words

The panel moves out of the header, which grows when it opens and pushes the map down. It becomes an overlay on the map stage. It fades in (`@starting-style`) and has no transition under `prefers-reduced-motion`. The labels lose «листья», «тесные ядра», «непроверенные машинные пары», «пар проверенных соседей». The service names (`two_core_atoms`, `tight_core_atoms`, `rules`) stay in the API.

**Files:**
- Modify: `web/src/features/home/HomeMap.tsx`, `web/src/features/home/home.css`, `web/src/features/map/RoleBlock.tsx`, `web/src/i18n/ru.json`, `web/src/i18n/en.json`, `web/src/features/home/HomeRoles.test.tsx`, `web/e2e/service/graph-roles.spec.ts`, `web/e2e/map.spec.ts`

- [ ] **Step 1: New copy.** Replace these keys in `roles` (keep all others), `ru.json`:

```json
    "neighbours_one": "Связана с {{count}} мыслью",
    "neighbours_few": "Связана с {{count}} мыслями",
    "neighbours_many": "Связана с {{count}} мыслями",
    "neighbours_other": "Связана с {{count}} мысли",
    "no_neighbours": "Подтверждённых связей пока нет",
    "unreviewed_one": "Ещё {{count}} — через связь ИИ, которая ждёт проверки",
    "unreviewed_few": "Ещё {{count}} — через связи ИИ, которые ждут проверки",
    "unreviewed_many": "Ещё {{count}} — через связи ИИ, которые ждут проверки",
    "unreviewed_other": "Ещё {{count}} — через связи ИИ, которые ждут проверки",
    "group_one": "В круге из {{count}} мысли",
    "group_few": "В круге из {{count}} мыслей",
    "group_many": "В круге из {{count}} мыслей",
    "group_other": "В круге из {{count}} мысли",
    "core_one": "В плотном узле из {{count}} мысли",
    "core_few": "В плотном узле из {{count}} мыслей",
    "core_many": "В плотном узле из {{count}} мыслей",
    "core_other": "В плотном узле из {{count}} мысли",
    "bridge_one": "Соединяет {{count}} круг",
    "bridge_few": "Соединяет {{count}} круга",
    "bridge_many": "Соединяет {{count}} кругов",
    "bridge_other": "Соединяет {{count}} круга",
    "show_paths": "Показать круги и пути",
    "cycle": "Круг: {{steps}}",
    "note": "{{scope}} · считаются только подтверждённые связи",
    "stat_atoms": "Мыслей",
    "stat_pairs": "Подтверждённых связей",
    "stat_isolated": "Без подтверждённых связей",
    "stat_groups": "Замкнутых кругов",
    "stat_twoCore": "Не на концах цепочек",
    "stat_tightCore": "В плотных узлах",
    "stat_bridges": "Мостов между кругами",
    "stat_unreviewed": "Связи ИИ на проверке"
```

`en.json` (the `_few`/`_many` forms repeat `_other`):

```json
    "neighbours_one": "Linked to {{count}} thought",
    "neighbours_other": "Linked to {{count}} thoughts",
    "no_neighbours": "No confirmed links yet",
    "unreviewed_one": "{{count}} more through an AI link awaiting review",
    "unreviewed_other": "{{count}} more through AI links awaiting review",
    "group_one": "In a loop of {{count}} thought",
    "group_other": "In a loop of {{count}} thoughts",
    "core_one": "In a dense knot of {{count}} thought",
    "core_other": "In a dense knot of {{count}} thoughts",
    "bridge_one": "Connects {{count}} loop",
    "bridge_other": "Connects {{count}} loops",
    "show_paths": "Show loops and paths",
    "cycle": "Loop: {{steps}}",
    "note": "{{scope}} · only confirmed links count",
    "stat_atoms": "Thoughts",
    "stat_pairs": "Confirmed links",
    "stat_isolated": "Without confirmed links",
    "stat_groups": "Closed loops",
    "stat_twoCore": "Not at a loose end",
    "stat_tightCore": "In dense knots",
    "stat_bridges": "Bridges between loops",
    "stat_unreviewed": "AI links awaiting review"
```

Delete `roles.rule` from both files. The rules version (`graph-roles/1`) is an internal name and no longer shows; `roles.data.rules` stays in the API.

- [ ] **Step 2: Tests first**

`HomeRoles.test.tsx` string updates:
- `"2 verified semantic neighbours"` → `"Linked to 2 thoughts"`
- `"3 verified semantic neighbours"` → `"Linked to 3 thoughts"`
- `"Bridge between 2 cyclic groups"` → `"Connects 2 loops"`
- `"All authors · rules graph-roles/1"` → `"All authors · only confirmed links count"`
- `"Mine · rules graph-roles/1"` → `"Mine · only confirmed links count"`
- `"Show cycles and paths"` → `"Show loops and paths"` (both places)
- `"Cycle: "` → `"Loop: "`
- `"In a cyclic group of 3 thoughts"` → `"In a loop of 3 thoughts"`
- `"No verified semantic neighbours yet"` → `"No confirmed links yet"`

Rename the first test to `"a selected bridge shows its stage, confirmed links, scope and the real path on demand"` and the second to `"a member of a loop and an isolated seed"`. Replace the last test with:

```ts
test("graph statistics open over the map in plain words", async () => {
  const user = userEvent.setup();
  await renderWithApp(<HomeMap pending={false} project="roles" />, "/?project=roles");
  const button = await screen.findByRole("button", { name: "Graph statistics" });
  await user.click(button);
  const stats = await screen.findByRole("region", { name: "Graph statistics" });
  // an overlay on the map stage, not a row of the header that would push the map down
  expect(stats.closest(".home__stage")).not.toBeNull();
  expect(stats.closest(".home__head")).toBeNull();
  const value = (term: string) => within(stats).getByText(term).nextElementSibling?.textContent;
  expect(value("Thoughts")).toBe("32");
  expect(value("Confirmed links")).toBe("9");
  expect(value("Without confirmed links")).toBe("24");
  expect(value("Closed loops")).toBe("2");
  expect(value("Not at a loose end")).toBe("7");
  expect(value("In dense knots")).toBe("0");
  expect(value("Bridges between loops")).toBe("1");
  expect(value("AI links awaiting review")).toBe("0");
  expect(stats).toHaveTextContent("All authors · only confirmed links count");
  await user.click(button);
  expect(screen.queryByRole("region", { name: "Graph statistics" })).toBeNull();
});
```

`web/e2e/service/graph-roles.spec.ts`:
- `"2 проверенных смысловых соседа"` → `"Связана с 2 мыслями"`
- `"Переход между 2 циклическими группами"` → `"Соединяет 2 круга"`
- `"Все авторы · правила graph-roles/1"` → `"Все авторы · считаются только подтверждённые связи"`
- `"Показать циклы и пути"` → `"Показать круги и пути"`
- `"Цикл: "` → `"Круг: "`
- stats terms: `"Пар проверенных соседей"` → `"Подтверждённых связей"`, `"В 2-ядре (после отсева листьев)"` → `"Не на концах цепочек"`, `"В тесных ядрах"` → `"В плотных узлах"`, `"Переходов между группами"` → `"Мостов между кругами"`
- `"Мои · правила graph-roles/1"` → `"Мои · считаются только подтверждённые связи"`

`web/e2e/map.spec.ts`, inside `test.describe("English memory map", …)`:

```ts
  test("statistics open over the map without moving it", async ({ page }) => {
    await page.goto("./?view=map&project=roles");
    const canvas = page.locator(".memory-map__canvas").first();
    await expect(canvas).toBeVisible();
    const before = await canvas.boundingBox();
    await page.getByRole("button", { name: "Graph statistics" }).click();
    const stats = page.getByRole("region", { name: "Graph statistics" });
    await expect(stats).toContainText("Thoughts");
    expect(await canvas.boundingBox()).toEqual(before);
    expect(await stats.evaluate((el) => getComputedStyle(el).transitionDuration)).not.toBe("0s");
  });

  test("with reduced motion the panels appear without a transition", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("./?view=map&project=roles");
    await page.getByRole("button", { name: "Graph statistics" }).click();
    const stats = page.getByRole("region", { name: "Graph statistics" });
    await expect(stats).toBeVisible();
    expect(await stats.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe("0s");
  });
```

- [ ] **Step 3: `RoleBlock.tsx`.** Replace `{t("roles.rule", { scope: scopeName, rules: roles.data.rules })}` with `{t("roles.note", { scope: scopeName })}`.

- [ ] **Step 4: `HomeMap.tsx`**

1. The two buttons close each other's panel, so at most one overlay covers the map:

```tsx
            onPress={() => {
              setStatsOpen(!statsOpen);
              setFiltersOpen(false);
            }}
```

on the statistics button, and the same with the names swapped on the filters button.
2. Cut the statistics `<section>` out of `<header className="home__head">` and paste it inside `<div className="home__stage">`, after `<MemoryMap … />`. It holds no controls, so it takes no keyboard handler; its button toggles it. Its opening tag and its rule line become:

```tsx
        <section
          id={`${filtersId}-stats`}
          hidden={!statsOpen}
          className="home__overlay home__stats"
          aria-label={t("roles.stats")}
        >
```

```tsx
              <p className="home__label">{t("roles.note", { scope: t(`roles.scope_${authorScope}`) })}</p>
```

The `<dl>` and the loading and error branches stay as they are.

- [ ] **Step 5: `home.css`.** The filters still use `.home__panel` until Task 11, so keep those rules. Add:

```css
/* panels over the map stage: they never push the map; they fade in unless the system asks for less motion */
.home__overlay:not([hidden]) {
  position: absolute;
  z-index: 4;
  display: grid;
  align-content: start;
  justify-items: start;
  gap: var(--s-xs);
  padding: var(--s-sm);
  border: 1px solid var(--separator);
  border-radius: var(--r-panel);
  background: var(--surface);
  box-shadow: var(--overlay-shadow);
  overflow-y: auto;
  opacity: 1;
  translate: 0 0;
  transition:
    opacity 160ms ease-out,
    translate 160ms ease-out;
}
.home__stats:not([hidden]) {
  top: var(--s-sm);
  left: var(--s-md);
  width: min(34rem, calc(100% - 2 * var(--s-md)));
  max-height: calc(100% - 2 * var(--s-sm));
}
@starting-style {
  .home__overlay:not([hidden]) {
    opacity: 0;
  }
  .home__stats:not([hidden]) {
    translate: 0 -6px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .home__overlay:not([hidden]) {
    transition: none;
  }
}
```

- [ ] **Step 6: Commit and check CI** (`web` job: `HomeRoles.test.tsx`, `keys.test.ts`, mock e2e `map.spec.ts` statistics tests; `web-service` job: `graph-roles.spec.ts`)

```bash
git add web/src/features/home web/src/features/map/RoleBlock.tsx web/src/i18n web/e2e/service/graph-roles.spec.ts web/e2e/map.spec.ts
git commit -m "feat(map): open graph statistics over the map and name its numbers in plain words"
git push
```

---

### Task 11: Larger All / Mine / AI and filters on the right

The All / Mine / AI control gets the capture home's control height: 36 px, the same as `.map-entry` in `capture.css`. On touch screens it gets 44 px, like the other map header controls. The filter panel becomes an overlay along the right edge of the map stage. The selected record's card moves left while the panel is open.

**Files:**
- Modify: `web/src/features/home/HomeMap.tsx`, `web/src/features/home/home.css`, `web/e2e/map.spec.ts`

- [ ] **Step 1: Failing browser test** (`web/e2e/map.spec.ts`, inside `test.describe("English memory map", …)`)

```ts
  test("All / Mine / AI is as tall as the capture home's controls", async ({ page, isMobile }) => {
    test.skip(isMobile, "touch screens use 44 px targets");
    await page.goto("./?view=map");
    const group = await page.getByRole("radiogroup", { name: "Author" }).boundingBox();
    expect(group?.height ?? 0).toBeGreaterThanOrEqual(36);
    const label = await page.getByRole("radiogroup", { name: "Author" }).locator("label").first().boundingBox();
    expect(label?.height ?? 0).toBeGreaterThanOrEqual(30);
  });

  test("filters open in a panel on the right without moving the map", async ({ page }) => {
    await page.goto("./?view=map");
    const canvas = page.locator(".memory-map__canvas").first();
    await expect(canvas).toBeVisible();
    const before = await canvas.boundingBox();
    await page.getByRole("button", { name: "Graph statistics" }).click();
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await expect(page.getByRole("region", { name: "Graph statistics" })).toBeHidden();
    const filters = page.getByRole("region", { name: "Memory Map filters" });
    await expect(filters).toBeVisible();
    expect(await canvas.boundingBox()).toEqual(before);
    const panel = await filters.boundingBox();
    const stage = await page.locator(".home__stage").boundingBox();
    if (!panel || !stage) throw new Error("no layout");
    expect(Math.abs(panel.x + panel.width - (stage.x + stage.width))).toBeLessThan(1);
  });
```

The first test of the describe (`"opening the Memory Map from Home leaves its secondary controls collapsed"`) already checks that the filter controls are hidden, shown after `Filters`, and that `Escape` returns focus. It must stay green.

- [ ] **Step 2: Move the filter panel.** In `HomeMap.tsx`, cut the filters `<section id={filtersId} …>` out of the header and paste it into `<div className="home__stage">` after the statistics section. Change only its class: `className="home__overlay home__filter-panel"`. Its `onKeyDown` Escape handler and its content stay.

- [ ] **Step 3: CSS.** In `home.css`, retire the header panel rules: replace `.home__current, .home__panel { flex-basis: 100%; min-width: 0; }` with `.home__current { flex-basis: 100%; min-width: 0; }` and merge it with the other `.home__current` block; delete `.home__panel:not([hidden]) { … }`; in `@media (max-width: 40rem)` remove `.home__panel` from the `.home__line, .home__current, .home__panel` list. Then replace the `.home__author` and `.home__author label` rules with:

```css
.home__author {
  display: inline-flex;
  align-items: stretch;
  min-height: 36px;
  border: 1px solid var(--line, currentColor);
  border-radius: 999px;
  padding: 2px;
  gap: 2px;
}
.home__author label {
  position: relative;
  display: inline-flex;
  align-items: center;
  padding: 0 16px;
  border-radius: 999px;
  font-size: var(--t-label);
  cursor: pointer;
}
```

Add `.home__author` to the `@media (pointer: coarse)` list that sets `min-height: 44px`. Add the panel:

```css
.home__filter-panel:not([hidden]) {
  top: 0;
  right: 0;
  bottom: 0;
  width: min(20rem, 100%);
  border-width: 0 0 0 1px;
  border-radius: 0;
}
@starting-style {
  .home__filter-panel:not([hidden]) {
    translate: 12px 0;
  }
}
/* the selected record's card stays visible to the left of the filters */
.home__stage:has(> .home__filter-panel:not([hidden])) .home__card {
  right: calc(min(20rem, 100%) + var(--s-md));
}
@media (max-width: 40rem) {
  /* on a phone the panel covers the map; the card waits under it at its usual place */
  .home__stage:has(> .home__filter-panel:not([hidden])) .home__card {
    right: var(--s-md);
  }
}
```

- [ ] **Step 4: Commit and check CI** (`web` job: mock e2e `map.spec.ts` on `desktop` and `phone`; `HomeMap.test.tsx`; `web-service` job: `molecule-map.spec.ts` and `graph-author-scope.spec.ts`, which click «Мои» in the radiogroup)

```bash
git add web/src/features/home web/e2e/map.spec.ts
git commit -m "feat(map): larger All / Mine / AI control and filters in a right-side panel"
git push
```

---

### Task 12: Final check

- [ ] **Step 1:** On the last push, all of `web`, `web-service`, `test` and `commits` are green. Download `map-benchmark` and record `dragFps` and `panFps` for 1138 and 10 000 atoms in the PR description.
- [ ] **Step 2:** `git grep -n -i -P "(?<![a-z])sky|звёзд|звезд" -- web README.md README.ru.md docs/assets tools tests` lists only the legacy-key files named in `web/tests/naming.test.ts`.
- [ ] **Step 3:** Open or update the PR from `feat/ux-overhaul` to `main` with a section «Часть 3 · Карта памяти»: what changed, the benchmark numbers, and the cross-part notes for parts 5 and 6.
