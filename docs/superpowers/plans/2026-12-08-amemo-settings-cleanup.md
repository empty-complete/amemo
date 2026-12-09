# Settings cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Settings becomes a plain Orca-like list. «Общие» merges into «Профиль». Every helper paragraph becomes a short label or is removed. «Виды атомов» lists the kinds in place, without the «Открыть таблицу» button, hides pack kinds that hold no records and uses sentence case. «Клавиши» and every other section get exactly one divider between rows and none after the last row.

**Architecture:** Part 5 of [the 0.1.0a13 review](../specs/2026-12-08-amemo-ux-overhaul-design.md). This is a web-only change: no API, schema or pack changes. `SettingsView.tsx` keeps its section/item model. The profile section takes over the items of the general section. `Row` stops rendering hints. A new kinds section renders rows from `GET /templates?target=atom`, filtered by a pure helper in `features/kinds/shown.ts`. That helper also owns the sentence-case rule and is reused by the `/kinds` catalogue. Dividers move from `border-bottom` on every row to a `border-top` on the second and later siblings.

**Tech Stack:** React 19, TanStack Router/Query, react-i18next, HeroUI v3, Vitest + Testing Library + MSW mocks, Playwright. All tests run only in GitHub Actions (`AGENTS.md`). The checks are in the `web` job of `.github/workflows/web.yml` (biome lint, `tsc -b`, `vitest run`, mock-app Playwright) and the `web-service` job of the same workflow (Playwright against the real service, `playwright.service.config.ts`). Commit messages are checked by the `commits` workflow. Do not run tests locally.

**Out of scope:** «Хранитель», agents and «Фоновое связывание» (sections `linking` and `agents`, i.e. `MaintenanceSection` and `AgentSettings`) belong to part 4. Leave their items, hints and i18n keys untouched. The `sky.*` names in `CORE_PLUGINS` and `settings.core.*` belong to part 3. If part 3 lands first, apply the deletions below to the renamed keys.

---

## Where kinds come from, and which ones are «служебные»

- `GET /templates?target=atom` (`amemo/api.py: templates` → `amemo/forms.py: views`) returns one `TemplateView` per concept in the `kind` scheme: `code`, `pack` (the concept's `origin`), `label`, `editable` (`origin == "mine"`) and `records` (the number of atoms of this kind).
- The concepts come from three places:
  - The core pack vocabulary `amemo/packs/core/vocab/kind.yaml`: `fact, term, method, decision, question, lesson, requirement, parameter, note`. Labels are lower case («решение»).
  - Domain packs from `AMEMO_PACKS`. The owner loads `ksg-facade`, whose `vocab/kind.yaml` adds `norm` («норма»), `formula` («формула») and `calculation` («**расчёт**»).
  - The person's own kinds (pack `mine`, edited in `KindDrawer`).
- `amemo/packs/core/templates/*.yaml` are not kinds. `has_label`, `has_source` and `has_value` are interface templates and `decision`/`note`/`parameter` are per-kind rules. They never appear as list entries because the list is built from concepts, not template files.
- «Расчёт» is therefore the `calculation` kind of the owner's domain pack. «Решение» is the core `decision` kind. Both are kinds that agents use when they ingest documents, and the person does not write them. On the owner's base they show up as empty entries. The old catalogue capitalised only core labels (`type.pack === "core"`), so pack kinds kept lower case («расчёт» next to «Решение»). That is the case inconsistency the owner saw.

**Decision.** The settings list shows a kind when **any** of these holds:

1. it is `note`, the kind every capture gets;
2. it is the person's own kind (`editable`);
3. it holds records (`records > 0`), or its count is unknown (`records` absent).

The list hides every other kind: a kind from the core or a domain pack with zero records. Nothing is deleted or renamed. Records keep their kind, the write-side `KindPicker` still offers every kind, and the `/kinds` catalogue (menu link and command palette) still shows the full vocabulary. Once an agent writes the first `calculation`, the kind appears in the list. This rule never hides memory, and it needs no new pack field, so the owner's external pack stays as it is. All names in the list go through one `sentence()` helper (first letter upper, rest as written). The `/kinds` catalogue uses the same helper.

## Helper text audit (sections in scope)

| Section | Before (ru / en) | After (ru / en) |
|---|---|---|
| Профиль | label `settings.displayName` «Как к вам обращаться?» / «What should we call you?» + hint `settings.nameHint` «Для приветствия на этом устройстве.» / «Used in the greeting on this device.» | label «Имя» / «Name»; hint deleted |
| Профиль (from Общие) | `signin.leave_hint` «Токен будет стёрт с этого устройства.» / «The token will be erased from this device.» under «Выйти» | paragraph and key deleted |
| Профиль (from Общие) | `updates.locked` «amemo обновляет приложение: включить или выключить автообновление — в меню значка amemo в области уведомлений, пункт «Обновлять автоматически».» / «The amemo app installs updates: turn automatic updates on or off in the amemo tray icon menu, «Update automatically».» | «Автообновление — в меню значка amemo» / «Auto-update is in the amemo tray menu» |
| Профиль (from Общие) | `updates.manual_docker` «amemo в Docker: служба сама не обновляется — обновите образ.» / «amemo runs in Docker: the service does not update itself — update the image.» | «В Docker обновите образ» / «In Docker, update the image» |
| Профиль (from Общие) | `updates.manual_source` «amemo поставлен из исходников или не с PyPI: обновите тем же способом.» / «amemo is installed from source or not from PyPI: update it the same way.» | «Обновите тем же способом, каким ставили» / «Update the way you installed amemo» |
| Диктовка | `speech.privacy` «Звук распознаётся на компьютере, где работает ваша служба amemo. В черновик попадает только текст. Одна запись длится до трёх минут.» / «Recordings are transcribed on the computer running your amemo service. Only the transcript is added to your draft. Up to three minutes per recording.» | «Распознаётся локально, до 3 минут за раз» / «Transcribed locally, up to 3 minutes at a time» |
| Диктовка | `speech.custom` «Другая многоязычная модель Whisper в формате CTranslate2 на Hugging Face» / «Other multilingual CTranslate2 Whisper model on Hugging Face» | «Другая модель Whisper (CTranslate2)» / «Other Whisper model (CTranslate2)» |
| Оформление | none | none |
| Файлы и ссылки | label `settings.new_in` «Куда класть новые записи» / «Where new records go»; placeholder `settings.new_in_root` «Пусто — в корень» / «Empty — the root»; hint `settings.new_in_hint` (4 sentences about Obsidian, missing folders and agents) | label «Папка для новых записей» / «Folder for new records»; placeholder «Корень» / «Root»; hint deleted |
| Виды атомов | `catalogue.hint` «Выберите вид, чтобы открыть его записи.» / «Choose a type to see its records.», button `catalogue.open` «Открыть таблицу» / «Open catalogue» | both keys deleted; rows are links (name, count, chevron) |
| Клавиши | none | none |
| Плагины ядра | `settings.core_hint.*`, one sentence per switch | whole `core_hint` object deleted |
| (unused) | `settings.folder_depth`, `folder_depth_hint`, `depth_1`, `depth_2`, `depth_3`, `sky_label`, `sky_label_hint`, `sky_label_n` (no references in `src`) | deleted |
| (merged away) | `settings.s_general` «Общие» / «General» | deleted |

Error messages (`speech.errors.*`) and status lines (`updates.state_*`) are not helper text and stay as they are.

---

### Task 1: One rule for which kinds a person sees and how they are written

**Files:**
- Create: `web/src/features/kinds/shown.ts`
- Create: `web/src/features/kinds/shown.test.ts`
- Modify: `web/src/features/kinds/KindCatalogue.tsx` (the `label` line in `entries`)
- Modify: `web/src/features/kinds/KindCatalogue.test.tsx`

- [ ] **Step 1: Write the failing tests**

```ts
// web/src/features/kinds/shown.test.ts
import type { Template } from "../write/proposal";
import { personKinds, sentence } from "./shown";

const kind = (code: string, pack: string, records: number | undefined, editable = false): Template => ({
  code,
  pack,
  label: { ru: code },
  target: "atom",
  applies_to: code,
  description: null,
  family: "work",
  form: [],
  body: "wanted",
  widgets: [],
  editable,
  records,
});

test("kind names are written in sentence case whatever the pack wrote", () => {
  expect(sentence("расчёт", "ru")).toBe("Расчёт");
  expect(sentence("Заметка", "ru")).toBe("Заметка");
  expect(sentence("field reading", "en")).toBe("Field reading");
  expect(sentence("", "ru")).toBe("");
});

test("pack kinds without records are hidden; notes, own kinds and kinds in use stay", () => {
  const all = [
    kind("note", "core", 0),
    kind("decision", "core", 0),
    kind("calculation", "ksg-facade", 0),
    kind("norm", "ksg-facade", 4),
    kind("field_reading", "mine", 0, true),
    kind("fact", "core", undefined),
  ];
  expect(personKinds(all).map((x) => x.code)).toEqual(["note", "norm", "field_reading", "fact"]);
});
```

Append to `web/src/features/kinds/KindCatalogue.test.tsx`:

```tsx
test("a pack kind written in lower case is shown in sentence case like the core kinds", async () => {
  const sensor = db.templates.find((x) => x.code === "sensor_reading");
  if (!sensor) throw new Error("templates.json has no sensor_reading");
  sensor.label = { ru: "показание датчика", en: "sensor reading" };
  await renderWithApp(<KindCatalogue />);
  const region = screen.getByRole("region", { name: "Виды атомов" });
  expect(await within(region).findByRole("link", { name: /^Показание датчика/ })).toBeInTheDocument();
});
```

- [ ] **Step 2: Implement the helper**

```ts
// web/src/features/kinds/shown.ts
// Which atom kinds a person sees in Settings, and how their names are written in every kinds list.
import type { Template } from "../write/proposal";

/** Sentence case for a kind name. Pack vocabularies write labels in lower case («расчёт»), lists show «Расчёт». */
export function sentence(name: string, lang: string): string {
  return name.charAt(0).toLocaleUpperCase(lang) + name.slice(1);
}

/** Kinds the person sees in Settings: «note» (every capture), the person's own kinds and every kind that holds
 * records. A core or domain-pack kind with no records (agents' «calculation», «decision» on a personal base) is
 * hidden. Its records, the write-side KindPicker and the /kinds catalogue are unaffected. An unknown count shows
 * the kind, so the list never hides memory. */
export function personKinds(types: readonly Template[]): Template[] {
  return types.filter((x) => x.code === "note" || x.editable || x.records === undefined || x.records > 0);
}
```

- [ ] **Step 3: Use sentence case in the catalogue.** In `KindCatalogue.tsx`, replace

```tsx
      const name = text(type.label) || type.code;
      const label = type.pack === "core" ? name.charAt(0).toLocaleUpperCase(lang) + name.slice(1) : name;
```

with

```tsx
      const label = sentence(text(type.label) || type.code, lang);
```

and add `import { sentence } from "./shown";`. The catalogue keeps listing every kind. The `/kinds` e2e (`web/e2e/service/atom-types.spec.ts`, second test) checks that it has one tile per vocabulary entry.

- [ ] **Step 4: Commit** `feat(kinds): one sentence-case rule and a person-facing kind filter`.

### Task 2: «Общие» merges into «Профиль», helper paragraphs become short labels

**Files:**
- Modify: `web/src/features/settings/SettingsView.tsx`
- Modify: `web/src/features/settings/store.ts` (default section)
- Modify: `web/src/i18n/ru.json`, `web/src/i18n/en.json`
- Create: `web/src/features/settings/SettingsView.test.tsx`
- Modify: `web/e2e/shell.spec.ts:321` and `:324`
- Modify: `web/e2e/service/capture-home.spec.ts:78`
- Modify: `web/e2e/service/folder-state.spec.ts:84`

- [ ] **Step 1: Write the failing tests**

```tsx
// web/src/features/settings/SettingsView.test.tsx
import { screen, within } from "@testing-library/react";
import { renderWithApp } from "../../test/render";
import { SettingsView } from "./SettingsView";

test("Profile holds what General had: name, language, updates and who is signed in", async () => {
  await renderWithApp(<SettingsView />);
  const nav = screen.getByRole("navigation", { name: "Разделы настроек" });
  expect(within(nav).queryByRole("button", { name: "Общие" })).toBeNull();
  expect(within(nav).getByRole("button", { name: "Профиль" })).toHaveAttribute("aria-current", "page");
  const profile = screen.getByRole("region", { name: "Профиль" });
  expect(within(profile).getByRole("textbox", { name: "Имя" })).toBeInTheDocument();
  expect(within(profile).getByRole("combobox", { name: "Язык" })).toBeInTheDocument();
  expect(await within(profile).findByRole("region", { name: "Версия и обновления" })).toBeInTheDocument();
  expect(await within(profile).findByText("Вы вошли как")).toBeInTheDocument();
});

test("an old link to General opens Profile", async () => {
  await renderWithApp(<SettingsView initial="general" />);
  expect(screen.getByRole("region", { name: "Профиль" })).toBeInTheDocument();
});

test("Files: a short label and placeholder, no explanation under it", async () => {
  const { container } = await renderWithApp(<SettingsView initial="files" />);
  expect(screen.getByRole("combobox", { name: "Папка для новых записей" })).toHaveAttribute(
    "placeholder",
    "Корень",
  );
  expect(container.querySelector(".settings__row small")).toBeNull();
  expect(screen.queryByText(/Obsidian/)).toBeNull();
});

test("Core plugins: switches with labels only", async () => {
  await renderWithApp(<SettingsView initial="core" />);
  expect(screen.getByRole("switch", { name: "Карта памяти" })).toBeInTheDocument();
  expect(screen.queryByText(/Показывать карту/)).toBeNull();
});
```

(Task 3 adds the kinds tests and their imports to this file.)

- [ ] **Step 2: Rewrite `Row` without hints.** In `SettingsView.tsx` replace the `Row` function with

```tsx
/** Строка настройки: короткая подпись слева, значение справа. Пояснений под подписью нет. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="settings__row">
      <span>{label}</span>
      <span className="settings__ctl">{children}</span>
    </div>
  );
}
```

and the render call at the bottom of `SettingsView` with `<Row key={it.id} label={it.label}>`. Change the `Item` type comment so it reads as a search-only field:

```tsx
/** hint — only extra words for the settings search; it is never shown. */
type Item = { id: string; label: string; hint?: string; wide?: boolean; render: () => ReactNode };
```

- [ ] **Step 3: Merge the sections.** In `useSections()`, replace the `profile` and `general` entries with one section:

```tsx
    {
      id: "profile",
      icon: "user",
      title: t("settings.profile"),
      items: [
        { id: "display-name", label: t("settings.displayName"), render: () => <DisplayName /> },
        { id: "language", label: t("settings.language"), render: () => <Language /> },
        { id: "updates", label: t("updates.title"), wide: true, render: () => <UpdatesSection /> },
        { id: "about", label: t("settings.s_about"), wide: true, render: () => <About /> },
      ],
    },
```

Delete `hint: t("settings.new_in_hint"),` from the `files` item and `hint: t(\`settings.core_hint.${id}\`),` from the `core` items. In `About`, delete the line `<p className="muted">{t("signin.leave_hint")}</p>`. Replace the `NewInField` doc comment with

```tsx
/** Папка для новых записей этого интерфейса: путь, пусто — корень; подсказки — уже заведённые папки.
 * Сохраняется по Enter и при уходе из поля. */
```

- [ ] **Step 4: Default and legacy section id.** In `SettingsView`, change the signature default to `initial = "profile"` and the state to

```tsx
  const [current, setCurrent] = useState(() => (sections.some((x) => x.id === initial) ? initial : "profile"));
```

In `store.ts`, change `open(section = "general")` to `open(section = "profile")` and its comment to `/** Открыть окно настроек на разделе (по умолчанию — «Профиль»); null — закрыть. */`.

- [ ] **Step 5: Strings.** From `web/`, apply the audit table in one run. The files round-trip through `JSON.stringify(…, null, 2)` byte for byte, which was checked on 2026-12-08:

```bash
node -e '
const fs = require("fs");
const set = {
  ru: {
    "settings.displayName": "Имя",
    "settings.new_in": "Папка для новых записей",
    "settings.new_in_root": "Корень",
    "updates.locked": "Автообновление — в меню значка amemo",
    "updates.manual_docker": "В Docker обновите образ",
    "updates.manual_source": "Обновите тем же способом, каким ставили",
    "speech.privacy": "Распознаётся локально, до 3 минут за раз",
    "speech.custom": "Другая модель Whisper (CTranslate2)",
  },
  en: {
    "settings.displayName": "Name",
    "settings.new_in": "Folder for new records",
    "settings.new_in_root": "Root",
    "updates.locked": "Auto-update is in the amemo tray menu",
    "updates.manual_docker": "In Docker, update the image",
    "updates.manual_source": "Update the way you installed amemo",
    "speech.privacy": "Transcribed locally, up to 3 minutes at a time",
    "speech.custom": "Other Whisper model (CTranslate2)",
  },
};
const drop = [
  "settings.nameHint", "settings.new_in_hint", "settings.s_general", "settings.core_hint",
  "settings.folder_depth", "settings.folder_depth_hint", "settings.depth_1", "settings.depth_2",
  "settings.depth_3", "settings.sky_label", "settings.sky_label_hint", "settings.sky_label_n",
  "signin.leave_hint",
];
for (const lang of ["ru", "en"]) {
  const path = `src/i18n/${lang}.json`;
  const o = JSON.parse(fs.readFileSync(path, "utf8"));
  const at = (k) => { const p = k.split("."); return [p.slice(0, -1).reduce((x, y) => x[y], o), p.at(-1)]; };
  for (const [k, v] of Object.entries(set[lang])) { const [obj, key] = at(k); if (!(key in obj)) throw k; obj[key] = v; }
  for (const k of drop) { const [obj, key] = at(k); if (!(key in obj)) throw k; delete obj[key]; }
  fs.writeFileSync(path, JSON.stringify(o, null, 2) + "\n");
}'
```

`catalogue.hint` and `catalogue.open` are still used by `KindsLink`. Task 3 deletes them together with it. `src/i18n/keys.test.ts` keeps both files in step.

- [ ] **Step 6: e2e strings.**
  - `web/e2e/shell.spec.ts:321`: `win.getByRole("button", { name: "Профиль", exact: true })`.
  - `web/e2e/shell.spec.ts:324`: `win.getByRole("combobox", { name: "Папка для новых записей" })`. The search for «папк» still finds it, now through the label.
  - `web/e2e/service/capture-home.spec.ts:78`: `settings.getByRole("textbox", { name: "Имя", exact: true })`.
  - `web/e2e/service/folder-state.spec.ts:84`: `dialog.getByRole("combobox", { name: "Folder for new records" })`.
  - `web/src/features/updates/updates.test.tsx:122` (`/обновите образ/`) still matches «В Docker обновите образ», so it needs no change.

- [ ] **Step 7: Commit** `feat(settings): merge General into Profile and replace helper paragraphs with short labels`.

### Task 3: «Виды атомов» listed in place

**Files:**
- Modify: `web/src/features/settings/SettingsView.tsx` (remove `KindsLink`, add `KindRows`, change the `kinds` section)
- Modify: `web/src/features/settings/settings.css` (list rows)
- Modify: `web/src/features/settings/SettingsView.test.tsx` (append)
- Modify: `web/e2e/service/atom-types.spec.ts` (first test)

- [ ] **Step 1: Write the failing tests.** In `SettingsView.test.tsx`, change the imports to

```tsx
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { db } from "../../mocks/db";
import { renderWithApp } from "../../test/render";
import { kindsStore } from "../kinds/store";
import { SettingsView } from "./SettingsView";
import { settingsWindow } from "./store";

afterEach(() => {
  vi.restoreAllMocks();
  act(() => kindsStore.close());
});
```

and append:

```tsx
test("atom kinds are listed in place: note first, no table button, no empty pack kinds", async () => {
  for (const r of db.records) if (r.target === "atom" && r.kind_or_class === "decision") r.kind_or_class = "fact";
  await renderWithApp(<SettingsView initial="kinds" />);
  const region = screen.getByRole("region", { name: "Виды атомов" });
  const rows = await within(region).findAllByRole("link");
  expect(rows[0]).toHaveAccessibleName(/^Заметка/);
  expect(within(region).getByRole("link", { name: /^Вопрос/ })).toHaveAttribute(
    "href",
    expect.stringContaining("question"),
  );
  // core «decision» without records and the meteo pack's «sensor_reading» (0 records in the sample) are hidden
  expect(within(region).queryByRole("link", { name: /Решение/i })).toBeNull();
  expect(within(region).queryByRole("link", { name: /Показание датчика/i })).toBeNull();
  expect(screen.queryByRole("button", { name: "Открыть таблицу" })).toBeNull();
});

test("a pack kind in use is listed in sentence case with its count", async () => {
  const sensor = db.templates.find((x) => x.code === "sensor_reading");
  const fact = db.records.find((r) => r.target === "atom" && r.kind_or_class === "fact");
  if (!sensor || !fact) throw new Error("fixture");
  sensor.label = { ru: "показание датчика", en: "sensor reading" };
  fact.kind_or_class = "sensor_reading";
  await renderWithApp(<SettingsView initial="kinds" />);
  const region = screen.getByRole("region", { name: "Виды атомов" });
  expect(await within(region).findByRole("link", { name: /^Показание датчика/ })).toHaveTextContent("1 запись");
});

test("«Мои виды» closes Settings and opens the kind editor", async () => {
  const user = userEvent.setup();
  const close = vi.spyOn(settingsWindow, "close");
  const open = vi.spyOn(kindsStore, "open");
  await renderWithApp(<SettingsView initial="kinds" />);
  await user.click(await screen.findByRole("button", { name: "Мои виды" }));
  expect(close).toHaveBeenCalled();
  expect(open).toHaveBeenCalledWith();
});
```

- [ ] **Step 2: Implement `KindRows`.** In `SettingsView.tsx`:
  - Replace `import { useNavigate } from "@tanstack/react-router";` with `import { Link } from "@tanstack/react-router";`.
  - Add these imports: `import { errorText } from "../../api/errors";`, `import { useText } from "../../ui/lang";`, `import { RegionState } from "../../ui/RegionState";`, `import { personKinds, sentence } from "../kinds/shown";` and `import { kindsStore } from "../kinds/store";`.
  - Delete `KindsLink` and add:

```tsx
/** Виды атомов списком, как в Orca: имя, число записей, переход к выборке. Служебные виды пакетов без записей
 * скрыты (kinds/shown.ts); свои виды правятся в «Мои виды». */
function KindRows() {
  const { t } = useTranslation();
  const { lang, text } = useText();
  const types = useQuery({ ...q.templates("atom"), staleTime: 0 });
  const session = useQuery(q.session());
  if (types.error)
    return (
      <RegionState
        state="error"
        message={errorText(types.error, t("region.offline"))}
        retry={() => void types.refetch()}
      />
    );
  if (!types.data) return <RegionState state="loading" />;
  const byName = new Intl.Collator(lang);
  const rows = personKinds(types.data)
    .map((type) => ({ type, label: sentence(text(type.label) || type.code, lang) }))
    .sort(
      (a, b) =>
        Number(b.type.code === "note") - Number(a.type.code === "note") || byName.compare(a.label, b.label),
    );
  return (
    <>
      <ul className="settings__list">
        {rows.map(({ type, label }) => (
          <li key={type.code}>
            <Link
              className="settings__item"
              to="/records"
              search={{ target: "atom", kind: [type.code] }}
              onClick={() => settingsWindow.close()}
            >
              <span>{label}</span>
              {typeof type.records === "number" && (
                <span className="muted">{t("records.count", { count: type.records })}</span>
              )}
              <Icon name="chev" size={13} />
            </Link>
          </li>
        ))}
      </ul>
      {session.data?.can_write && session.data.agent.startsWith("person:") && (
        <Button
          variant="outline"
          onPress={() => {
            settingsWindow.close();
            kindsStore.open();
          }}
        >
          {t("kinds.title")}
        </Button>
      )}
    </>
  );
}
```

  - Replace the `kinds` section's items with `[{ id: "kinds", label: t("catalogue.title"), wide: true, render: () => <KindRows /> }]`.
  - Delete the keys `catalogue.hint` and `catalogue.open` from `web/src/i18n/ru.json` and `web/src/i18n/en.json`. They are now unused (see the audit table).

- [ ] **Step 3: List row styles.** Append to `settings.css`:

```css
/* список внутри раздела (виды атомов): строки-ссылки с одним разделителем между ними */
.settings__list {
  display: grid;
  margin: 0 0 var(--s-sm);
  padding: 0;
  list-style: none;
}
.settings__list > li + li {
  border-top: 1px solid var(--separator);
}
.settings__item {
  display: flex;
  align-items: center;
  gap: var(--s-sm);
  padding: var(--s-sm) 0;
  color: var(--foreground);
  font-size: var(--t-label);
  text-decoration: none;
}
.settings__item > span:first-child {
  flex: 1;
  min-width: 0;
}
.settings__item svg {
  color: var(--muted);
}
.settings__item:hover > span:first-child {
  text-decoration: underline;
}
.settings__item:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
```

- [ ] **Step 4: Rewrite the settings e2e.** In `web/e2e/service/atom-types.spec.ts`, replace the first test (it pressed «Открыть таблицу») with:

```ts
test("Settings lists atom kinds in place and a row opens its exact ordinary list by keyboard", async ({
  page,
}, testInfo) => {
  await page.goto("./");
  await page.getByRole("button", { name: "Меню", exact: true }).click();
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Настройки" });
  await settings.getByRole("button", { name: "Виды атомов", exact: true }).press("Enter");
  await expect(settings.getByRole("button", { name: "Открыть таблицу" })).toHaveCount(0);
  const kinds = settings.getByRole("region", { name: "Виды атомов" });
  const row = kinds.getByRole("link", { name: /^Вопрос/ });
  const count = (await (await page.request.get("/api/v1/records?target=atom&kind=question")).json()).total;
  await expect(row).toContainText(String(count));
  await page.screenshot({ path: testInfo.outputPath("ru-settings-kinds.png") });
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(settings).toHaveCount(0);
  await expect(page).toHaveURL(/\/records\?/);
  expect(new URL(page.url()).searchParams.get("target")).toBe("atom");
  await expect(page.getByRole("combobox", { name: "Вид", exact: true })).toHaveValue("question");
  await expect(page.locator("main .page-head .count")).toHaveText(new RegExp(`^${count} `));

  // the full table stays at /kinds: tiles after «Настроить шаблоны» in tab order
  await page.goto("./kinds");
  const catalogue = page.getByRole("region", { name: "Виды атомов" });
  await expect(catalogue.getByRole("link", { name: /Вопрос/ })).toContainText(/Открытый вопрос/);
  await page.getByRole("link", { name: "Настроить шаблоны" }).focus();
  await page.keyboard.press("Tab");
  await expect(catalogue.locator("ul a").first()).toBeFocused();
});
```

- [ ] **Step 5: Commit** `feat(settings): list atom kinds in place and hide empty pack kinds`.

### Task 4: One divider between rows, none after the last

The double line in «Клавиши» comes from two rules. Every `.settings__keys td` has `border-bottom`, and the wrapper `.settings__wide` around the table has its own `border-bottom` below its padding. The last row therefore gets two lines, with a line after the end of the list. Every `.settings__row` also draws a `border-bottom`, so each section ends with a line too.

**Files:**
- Modify: `web/src/features/settings/settings.css`
- Create: `web/e2e/settings.spec.ts`

- [ ] **Step 1: Write the failing e2e** (mock app, runs in both `desktop` and `phone` projects):

```ts
// web/e2e/settings.spec.ts
import { expect, type Locator, test } from "@playwright/test";

const borders = (scope: Locator, selector: string) =>
  scope.locator(selector).evaluateAll((els) =>
    els.map((el) => {
      const s = getComputedStyle(el);
      return `${s.borderTopWidth}/${s.borderBottomWidth}`;
    }),
  );

test("settings rows have one divider between them and none after the last", async ({ page }) => {
  await page.goto("./settings");
  const nav = page.getByRole("navigation", { name: "Разделы настроек" });
  for (const name of ["Профиль", "Плагины ядра", "Клавиши"]) {
    await nav.getByRole("button", { name, exact: true }).click();
    const group = page.getByRole("region", { name, exact: true });
    const rows = await borders(group, ":scope > .settings__row, :scope > .settings__wide");
    expect(rows[0]).toBe("0px/0px");
    for (const r of rows.slice(1)) expect(r).toBe("1px/0px");
  }
  const keys = page.getByRole("region", { name: "Клавиши", exact: true });
  const cells = await keys.locator(".settings__keys tr").evaluateAll((trs) =>
    trs.map((tr) =>
      [...tr.children].map((td) => {
        const s = getComputedStyle(td);
        return `${s.borderTopWidth}/${s.borderBottomWidth}`;
      }),
    ),
  );
  expect(cells.length).toBeGreaterThan(1);
  expect(cells[0]).toEqual(["0px/0px", "0px/0px"]);
  for (const row of cells.slice(1)) expect(row).toEqual(["1px/0px", "1px/0px"]);
});
```

- [ ] **Step 2: CSS.** In `settings.css`:
  - In `.settings__row`, delete `border-bottom: 1px solid var(--separator);`.
  - In `.settings__wide`, delete `border-bottom: 1px solid var(--separator);`.
  - After `.settings__wide { … }`, add

```css
/* один разделитель между строками раздела, без линии после последней */
.settings__group > :is(.settings__row, .settings__wide) + :is(.settings__row, .settings__wide) {
  border-top: 1px solid var(--separator);
}
```

  - Replace the `.settings__keys` and `.settings__keys td` rules with the following. `separate` spacing makes the cell borders exactly what is declared, so the browser does not collapse or merge them:

```css
.settings__keys {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: var(--t-label);
}
.settings__keys td {
  padding: var(--s-xs) 0;
}
.settings__keys tr + tr td {
  border-top: 1px solid var(--separator);
}
```

- [ ] **Step 3: Commit** `fix(settings): draw one divider between rows and none after the last`.

### Task 5: Push and verify

- [ ] Push `feat/ux-overhaul` and open a draft PR to `main` (or add the commits to the open one).
- [ ] Wait for these to pass:
  - the `web` job of the `web` workflow: `npm run lint`, `typecheck`, `npm test` (Vitest: `shown.test.ts`, `KindCatalogue.test.tsx`, `SettingsView.test.tsx`, `keys.test.ts`, `updates.test.tsx`) and `npm run e2e` (`settings.spec.ts`, `shell.spec.ts`);
  - the `web-service` job: `atom-types.spec.ts`, `capture-home.spec.ts`, `folder-state.spec.ts`;
  - the `commits` workflow.
- [ ] If a run hangs, close and reopen the PR. Fix failures from the job logs only, not from local runs.
- [ ] Look at the `ru-settings-kinds.png` artifact from `web-service` (`playwright-report-service`). The list should show «Заметка» first, sentence case and no empty pack kinds.

---

**Self-review against the spec (part 5):**
- «Общие» merged into «Профиль»: Task 2, Steps 3–4.
- Short labels instead of explanations: the audit table, then Task 2, Steps 2 and 5.
- Kinds shown in place, no «открыть таблицу», no service kinds, one letter case: Task 1 and Task 3.
- «Клавиши» with one divider and no trailing line, applied the same way to every section: Task 4.

**Left for other parts:** `KindPicker` (writing) still shows raw labels. Its list is internally consistent, so it stays out of scope. The `KindDrawer` intro sentence (`kinds.intro`) is in the drawer, not in Settings. Where the `/kinds` table lives in the navigation is decided by part 2.
