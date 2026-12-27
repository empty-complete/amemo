// Настройки разделами, как в Obsidian: слева поиск и разделы, справа строки «подпись — значение». Одна разметка —
// и в окне (кнопка внизу панели папок, Ctrl+,), и на странице /settings.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ComboBox, Input, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { useAuthToken } from "../../api/auth";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { changeLocale, i18n, type Locale } from "../../app/i18n";
import { registry } from "../../app/registry-instance";
import { useNewNoteFolder } from "../../app/shell/folderTree";
import { applyTheme, readTheme, type Theme } from "../../app/theme";
import { Fold } from "../../ui/Fold";
import { agentName } from "../../ui/format";
import { Icon, type IconName } from "../../ui/icons";
import { useText } from "../../ui/lang";
import {
  EFFECTS_LEVELS,
  type EffectsLevel,
  setEffectsChoice,
  useEffectsLevel,
} from "../../ui/motion/effects";
import { MOD } from "../../ui/platform";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { BundleTabs } from "../bundles/BundlesPage";
import { ConnectionsSection } from "../connections/ConnectionsSection";
import { useCanConnect } from "../connections/connections";
import { useMigrationOpen } from "../crystals/migrationView";
import { personKinds, sentence } from "../kinds/shown";
import Card from "../people/Card";
import People from "../people/People";
import { SpeechSection } from "../speech/SpeechSection";
import { usagePolling, useUsagePolling } from "../statusbar/usage";
import StylesSection from "../styles/StylesSection";
import { TeamSection } from "../team/lazy";
import { UpdatesSection } from "../updates/UpdatesSection";
import { useMentionKind } from "../write/mentionKind";
import { CrystalsSection } from "./CrystalsSection";
import { DocumentSettings } from "./DocumentSettings";
import { Identity, ServerKeyLine } from "./identity/Identity";
import { Leave } from "./Leave";
import { useProfileName } from "./profile";
import { Row, Switch } from "./Row";
import {
  CLOUD_CHATS,
  CORE_PLUGINS,
  type CorePlugin,
  MY_KINDS,
  ONTOLOGY_LIBRARY,
  setCorePlugin,
  settingsWindow,
  teamOf,
  useCorePlugin,
} from "./store";
import { TagsSection } from "./TagsSection";
import "./settings.css";
// strings of the identity and project rows: a small bundle of the lazy settings chunk
import "../palette/palette.css";
import "./i18n/load";

// Zotero (literature, lit-34a): optional, its section and texts load only when the section is shown
const ZoteroSection = lazy(() =>
  import("../zotero/ZoteroSection").then((m) => ({ default: m.ZoteroSection })),
);
const KindDrawer = lazy(() => import("../kinds/KindDrawer").then((m) => ({ default: m.KindDrawer })));
const KeeperSettings = lazy(() =>
  import("../keeper/KeeperSettings").then((m) => ({ default: m.KeeperSettings })),
);

type Folder = components["schemas"]["Folder"];
const flat = (fs: Folder[]): string[] => fs.flatMap((f) => [f.path, ...flat(f.children)]);

/** «Имя»: the name that signs the person's records (PATCH /identity), or the name of this browser where the service
 * does not keep it. Saved on Enter and on leaving an edited field; a name of this browser not yet saved is shown with
 * a hint and becomes the signature only on Enter. Esc cancels the edit and leaves the window open. */
function DisplayName() {
  const { t } = useTranslation();
  const profile = useProfileName();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const shown = text ?? profile.value;
  // a cloud crystal is connected: a changed name goes there too, and the line says so before it is saved
  const crystals = useQuery({ ...q.crystals(), enabled: profile.editable && !profile.server });
  const cloud = !!crystals.data?.crystals.some((c) => c.remote);
  const everywhere = cloud && text !== null && !!text.trim() && text.trim() !== profile.saved;
  const save = async (explicit: boolean) => {
    const draft = text ?? (explicit && profile.pending ? profile.pending : null);
    if (draft === null) return;
    const next = draft.trim();
    if (!next || (next === profile.saved && !profile.pending)) {
      setText(null);
      setError("");
      return;
    }
    try {
      await profile.setName(next, everywhere);
      setText(null);
      setError("");
    } catch (e) {
      // a hidden character: one short line without its code (the code stays in the service log); another refusal
      // of the name itself (400): in the words of the field, not a common error
      setError(
        e instanceof ApiError && e.code === "hidden_character"
          ? t("join.hidden")
          : e instanceof ApiError && e.status === 400
            ? t("join.bad_name")
            : errorText(e, t("region.offline")),
      );
    }
  };
  const note =
    error ||
    (everywhere ? t("settings.name_everywhere") : "") ||
    (profile.pending && text === null ? t("settings.name_pending") : "");
  return (
    <span className="settings__name">
      <input
        className="fld"
        aria-label={t("settings.displayName")}
        maxLength={200}
        autoComplete="name"
        placeholder={t("settings.namePlaceholder")}
        disabled={!profile.ready || (!profile.editable && !profile.browser) || profile.saving}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? "settings-name-note" : undefined}
        value={shown}
        onChange={(e) => {
          setError("");
          setText(e.target.value);
        }}
        onBlur={() => void save(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save(true);
          }
          if (e.key === "Escape" && (text !== null || error)) {
            // the settings window stays open: Esc cancels the edit only
            e.preventDefault();
            e.stopPropagation();
            setText(null);
            setError("");
          }
        }}
      />
      {note && (
        <small
          id="settings-name-note"
          className={error ? "fielderr" : "muted"}
          role={error ? "alert" : undefined}
        >
          {note}
        </small>
      )}
    </span>
  );
}

function Language() {
  const { t, i18n } = useTranslation();
  return (
    <Select
      label={t("settings.language")}
      value={i18n.language.startsWith("en") ? "en" : "ru"}
      onChange={(v) => changeLocale(v as Locale)}
    >
      <option value="ru">{t("lang.ru")}</option>
      <option value="en">{t("lang.en")}</option>
    </Select>
  );
}

function ThemeSelect() {
  const { t } = useTranslation();
  const [theme, setTheme] = useState<Theme>(readTheme);
  return (
    <Select
      label={t("settings.theme")}
      value={theme}
      onChange={(value) => {
        const v = value as Theme;
        setTheme(v);
        applyTheme(v);
      }}
    >
      {(["system", "light", "dark"] as const).map((v) => (
        <option key={v} value={v}>
          {t(`theme.${v}`)}
        </option>
      ))}
    </Select>
  );
}

/** «Эффекты»: все, спокойные (без волны и стекла), выключены. Без выбора — по системному «уменьшить движение». */
function EffectsSelect() {
  const { t } = useTranslation();
  const level = useEffectsLevel();
  return (
    <Select label={t("settings.effects")} value={level} onChange={(v) => setEffectsChoice(v as EffectsLevel)}>
      {EFFECTS_LEVELS.map((v) => (
        <option key={v} value={v}>
          {t(`effects.${v}`)}
        </option>
      ))}
    </Select>
  );
}

/** Папка для новых записей этого интерфейса: путь, пусто — корень; подсказки — уже заведённые папки (общий список
 * подсказок, не системный). Сохраняется по Enter, выбором подсказки и при уходе из поля. */
function NewInField() {
  const { t } = useTranslation();
  const [newIn, setNewIn] = useNewNoteFolder();
  const [text, setText] = useState(newIn);
  const tree = useQuery(q.folders());
  const tidy = (value: string) =>
    value
      .split("/")
      .map((x) => x.trim())
      .filter(Boolean)
      .join("/");
  const save = (value = text) => {
    const path = tidy(value);
    setText(path);
    if (path !== newIn) setNewIn(path);
  };
  const needle = text.trim().toLowerCase();
  const paths = flat(tree.data?.folders ?? []).filter((p) => !needle || p.toLowerCase().includes(needle));
  return (
    <ComboBox
      aria-label={t("settings.new_in")}
      inputValue={text}
      onInputChange={setText}
      allowsCustomValue
      menuTrigger="focus"
      onSelectionChange={(key) => {
        if (key != null) save(String(key));
      }}
    >
      <Input
        className="fld"
        placeholder={t("settings.new_in_root")}
        spellCheck={false}
        onBlur={() => save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
        }}
      />
      <Popover className="palette" placement="bottom start">
        <ListBox className="palette__list">
          {paths.map((p) => (
            <ListBoxItem key={p} id={p} textValue={p} className="palette__opt">
              <span className="palette__label">{p}</span>
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}

/** Which kind of atom `@` marks in the quick capture (write/mentionKind.ts): the kinds a person sees. */
function MentionKind() {
  const { t } = useTranslation();
  const { lang, text } = useText();
  const [kind, setKind] = useMentionKind();
  const types = useQuery(q.templates("atom"));
  const byName = new Intl.Collator(lang);
  const rows = personKinds(types.data ?? [])
    .map((type) => ({ code: type.code, label: sentence(text(type.label) || type.code, lang) }))
    .sort((a, b) => byName.compare(a.label, b.label));
  if (!rows.some((r) => r.code === kind)) rows.unshift({ code: kind, label: kind });
  return (
    <Select label={t("settings.mention_kind")} value={kind} onChange={(v) => setKind(v)}>
      {rows.map((r) => (
        <option key={r.code} value={r.code}>
          {r.label}
        </option>
      ))}
    </Select>
  );
}

function About() {
  const { t, i18n } = useTranslation();
  const session = useQuery(q.session());
  const token = useAuthToken();
  return (
    <>
      {session.data && (
        <dl className="settings__about">
          <dt>{t("settings.who")}</dt>
          <dd>
            {agentName(
              session.data.agent,
              i18n.language,
              // Session.person is the reader's own only on their local service or on a team server
              session.data.local || session.data.role ? session.data.person : undefined,
            )}
          </dd>
          <dt>{t("settings.service")}</dt>
          <dd>{session.data.base_name || t("settings.base_unnamed")}</dd>
          <dt>{t("settings.version")}</dt>
          <dd>{session.data.amem_version}</dd>
        </dl>
      )}
      {token && <Leave onServer={!!session.data && !session.data.local && !!session.data.role} />}
    </>
  );
}

/** Чтение расхода лимитов провайдеров для строки состояния: на этом устройстве. */
function UsagePolling() {
  const { t } = useTranslation();
  const on = useUsagePolling();
  return <Switch label={t("statusbar.polling")} checked={on} onChange={(v) => usagePolling.set(v)} />;
}

function CoreToggle({ id }: { id: CorePlugin }) {
  const { t } = useTranslation();
  const on = useCorePlugin(id);
  return <Switch label={t(`settings.core.${id}`)} checked={on} onChange={(v) => setCorePlugin(id, v)} />;
}

/** Виды записей списком, как в Orca: имя, число записей, переход к выборке. Служебные виды пакетов без записей
 * скрыты (kinds/shown.ts); свои виды правятся в «Мои виды». */
function KindRows({ onMine }: { onMine: () => void }) {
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
        <Button variant="outline" onPress={onMine}>
          {t("kinds.title")}
        </Button>
      )}
    </>
  );
}

/** «Ctrl+Shift+K», «⌘K», «G R» → шаги последовательности, в каждом — клавиши сочетания. */
export function keyChords(keys: string): string[][] {
  return keys
    .split(" ")
    .filter(Boolean)
    .map((chord) => {
      const parts: string[] = [];
      let rest = chord;
      for (;;) {
        const m = rest.match(/^(⌘|⇧|⌥|⌃|(?:Ctrl|Shift|Alt|Meta|Cmd)\+)(?=.)/);
        if (!m?.[1]) break;
        parts.push(m[1].replace(/\+$/, ""));
        rest = rest.slice(m[1].length);
      }
      parts.push(rest);
      return parts;
    });
}

/** Клавиши: команды плагинов и клавиши редактора — справкой (переназначение — позже, как в Obsidian). */
function Hotkeys() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("en") ? "en" : "ru";
  const editor: [string, string][] = [
    [`${MOD}E`, t("settings.key_edit")],
    [`${MOD}Enter`, t("settings.key_save")],
    [`${MOD}K`, t("settings.key_search")],
    ["Shift+C", t("settings.key_collapse")],
  ];
  // the keys of «Проверка» work only on its page
  const review: [string, string][] = [
    ["J", t("settings.key_review_next")],
    ["K", t("settings.key_review_previous")],
    ["Y", t("settings.key_review_accept")],
    ["N", t("settings.key_review_refuse")],
    ["A", t("settings.key_review_advice")],
    ["S", t("settings.key_review_skip")],
  ];
  const rows: [string, string][] = [
    ...[...registry.commands.values()]
      .filter((c) => c.keys)
      .map((c) => [c.keys ?? "", c.title[lang]] as [string, string]),
    ...editor,
    ...review,
  ];
  return (
    <table className="settings__keys">
      <tbody>
        {rows.map(([keys, what]) => (
          <tr key={`${keys}-${what}`}>
            <td>{what}</td>
            <td>
              <span className="settings__chords" role="img" aria-label={keys}>
                {keyChords(keys).map((chord, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a fixed sequence of steps
                  <span key={i} className="settings__chord">
                    {chord.map((k, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: keys of one chord, in order
                      <kbd key={j}>{k}</kbd>
                    ))}
                  </span>
                ))}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** hint — only extra words for the settings search; it is never shown. */
/** bare — the item draws its own rows (the keeper tab). */
type Item = {
  id: string;
  label: string;
  hint?: string;
  /** an explanation behind «i» next to the label */
  info?: ReactNode;
  wide?: boolean;
  /** a wide item with its label as a subheading */
  titled?: boolean;
  bare?: boolean;
  render: () => ReactNode;
};
type Section = { id: string; icon: IconName; title: string; items: Item[] };

/** «О кристалле»: the crystal's records, documents, packs, backups and version, on the page /base. */
function AboutCrystal() {
  const { t } = useTranslation();
  // the migration from Obsidian is a page of its own: nothing foreign under it
  if (useMigrationOpen()) return null;
  return (
    <Link className="settings__item" to="/base" onClick={() => settingsWindow.close()}>
      <span>{t("nav.base")}</span>
      <Icon name="chev" size={13} />
    </Link>
  );
}

/** The import and export block under the crystals; it steps aside while the migration from Obsidian is open. */
function BundlesBeside() {
  const { t } = useTranslation();
  if (useMigrationOpen()) return null;
  return (
    // the forms of export and import are long and rarely used: they open under one line
    <Fold className="settings__bundles" summary={t("settings.s_bundles")}>
      <BundleTabs />
    </Fold>
  );
}

/** «Команда» on the team server itself: the signed-in member's role and uid come from the session. */
function ServerTeam() {
  const session = useQuery(q.session());
  return (
    <Suspense fallback={<RegionState state="loading" />}>
      <TeamSection
        place={SERVER}
        teamRole={session.data?.role ?? null}
        me={session.data?.person?.uid ?? null}
      />
    </Suspense>
  );
}
const SERVER = { kind: "server" } as const;

function useSections(onMine: () => void): Section[] {
  const { t } = useTranslation();
  const session = useQuery(q.session());
  const connect = useCanConnect();
  const off = new Set(session.data?.off ?? []);
  return withoutOff(off, !!session.data?.role, [
    {
      id: "profile",
      icon: "user",
      title: t("settings.profile"),
      items: [
        {
          id: "display-name",
          label: t("settings.displayName"),
          // the name signs records only where the service keeps it; with a token it only greets, in this browser
          info: t(
            session.data?.local || session.data?.role ? "settings.name_info" : "settings.name_info_browser",
          ),
          render: () => <DisplayName />,
        },
        // «Мой id» and «Личный ключ» (net-5): only the person of their own amemo; a server page says one line
        ...(session.data?.agent.startsWith("person:") && session.data.local
          ? [
              {
                id: "person-key",
                label: t("identity.key"),
                hint: t("identity.my_id"),
                wide: true,
                render: () => <Identity />,
              },
              // «Визитка» (net-12): under «Мой id» and «Личный ключ»
              {
                id: "person-card",
                label: t("settings.card"),
                render: () => <Card name={session.data?.person?.name ?? ""} />,
              },
            ]
          : session.data?.role
            ? [{ id: "person-key", label: t("identity.key"), render: () => <ServerKeyLine /> }]
            : []),
        { id: "language", label: t("settings.language"), render: () => <Language /> },
        { id: "updates", label: t("updates.title"), wide: true, render: () => <UpdatesSection /> },
        { id: "about", label: t("settings.s_about"), wide: true, render: () => <About /> },
      ],
    },
    // «Люди» (net-4): after «Профиль», only for the person of their own app — decisions about others stay here
    ...(session.data?.agent.startsWith("person:") && session.data.local && !session.data.role
      ? [
          {
            id: "people",
            icon: "team" as IconName,
            title: t("settings.s_people"),
            items: [{ id: "people", label: t("settings.s_people"), wide: true, render: () => <People /> }],
          },
        ]
      : []),
    {
      id: "speech",
      icon: "mic",
      title: t("speech.title"),
      items: [{ id: "speech", label: t("speech.models"), wide: true, render: () => <SpeechSection /> }],
    },
    {
      id: "appearance",
      icon: "theme",
      title: t("settings.s_appearance"),
      items: [
        { id: "theme", label: t("settings.theme"), render: () => <ThemeSelect /> },
        { id: "effects", label: t("settings.effects"), render: () => <EffectsSelect /> },
      ],
    },
    {
      id: "files",
      icon: "folder",
      title: t("settings.s_files"),
      items: [
        {
          id: "new_in",
          label: t("settings.new_in"),
          render: () => <NewInField />,
        },
        { id: "mention_kind", label: t("settings.mention_kind"), render: () => <MentionKind /> },
      ],
    },
    {
      id: "documents",
      icon: "file",
      title: t("docset.title"),
      items: [
        {
          id: "documents",
          label: t("docset.title"),
          hint: `${t("docset.docs")} ${t("docset.search")} ${t("docset.ocr")}`,
          bare: true,
          render: () => <DocumentSettings />,
        },
      ],
    },
    {
      id: "zotero",
      icon: "archive",
      title: "Zotero",
      items: [
        {
          id: "zotero",
          label: "Zotero",
          bare: true,
          render: () => (
            <Suspense fallback={<RegionState state="loading" />}>
              <ZoteroSection />
            </Suspense>
          ),
        },
      ],
    },
    {
      id: "kinds",
      icon: "stack",
      title: t("catalogue.title"),
      items: [
        { id: "kinds", label: t("catalogue.title"), wide: true, render: () => <KindRows onMine={onMine} /> },
      ],
    },
    {
      id: "tags",
      icon: "hash",
      title: t("tags.title"),
      items: [
        {
          id: "tags",
          label: t("tags.title"),
          hint: t("tags.hint"),
          wide: true,
          render: () => <TagsSection />,
        },
      ],
    },
    {
      id: "styles",
      icon: "text",
      title: t("styles.title"),
      items: [{ id: "styles", label: t("styles.title"), wide: true, render: () => <StylesSection /> }],
    },
    {
      id: "storage",
      icon: "crystal",
      title: t("settings.s_storage"),
      items: [
        {
          id: "crystals",
          label: t("settings.s_storage"),
          hint: `${t("crystals.create")} ${t("crystals.rename")} ${t("crystals.merge")}`,
          wide: true,
          render: () => <CrystalsSection />,
        },
        {
          id: "about",
          label: t("nav.base"),
          hint: `${t("basepage.details")} ${t("settings.s_bundles")}`,
          bare: true,
          render: () => <AboutCrystal />,
        },
        {
          id: "bundles",
          label: t("settings.s_bundles"),
          hint: `${t("bundles.title")} ${t("bundles.tab_export")} ${t("bundles.tab_import")}`,
          wide: true,
          render: () => <BundlesBeside />,
        },
      ],
    },
    ...(connect
      ? [
          {
            id: "connections",
            icon: "link" as const,
            title: t("connections.title"),
            items: [
              {
                id: "connections",
                label: t("connections.title"),
                hint: `${t("connections.connect_all")} Claude Codex ChatGPT Cursor Gemini Kimi`,
                wide: true,
                render: () => <ConnectionsSection />,
              },
            ],
          },
        ]
      : []),
    {
      id: "keeper",
      icon: "chat",
      title: t("keeper.title"),
      items: [
        {
          id: "keeper",
          label: t("keeper.title"),
          hint: `${t("keeper.provider")} ${t("keeper.model")} ${t("keeper.effort")} ${t("keeper.independent")} ${t("keeper.background")}`,
          bare: true,
          render: () => (
            <Suspense fallback={<RegionState state="loading" />}>
              <KeeperSettings />
            </Suspense>
          ),
        },
        {
          id: "usage",
          label: t("statusbar.polling"),
          hint: t("statusbar.polling_hint"),
          render: () => <UsagePolling />,
        },
      ],
    },
    {
      id: "hotkeys",
      icon: "code",
      title: t("settings.s_hotkeys"),
      items: [{ id: "keys", label: t("settings.s_hotkeys"), wide: true, render: () => <Hotkeys /> }],
    },
    {
      id: "core",
      icon: "shield",
      title: t("settings.s_core"),
      items: CORE_PLUGINS.map((id) => ({
        id,
        label: t(`settings.core.${id}`),
        render: () => <CoreToggle id={id} />,
      })),
    },
  ]);
}

/** A team server: sections and rows the role table refuses this member are left out (Session.off); «Команда» is added. */
function withoutOff(off: Set<string>, teamServer: boolean, sections: Section[]): Section[] {
  const { t } = i18n;
  const gone = (id: string) =>
    (id === "speech" && off.has("speech")) ||
    (id === "keeper" && off.has("catalyst")) ||
    (id === "updates" && off.has("updates")) ||
    (id === "documents" && off.has("documents"));
  const out = sections
    .filter((x) => !gone(x.id))
    .map((x) => ({ ...x, items: x.items.filter((i) => !gone(i.id)) }));
  if (!teamServer) return out;
  const at = out.findIndex((x) => x.id === "storage");
  out.splice(at < 0 ? out.length : at + 1, 0, {
    id: "team",
    icon: "team",
    title: t("team.section.title"),
    items: [{ id: "team", label: t("team.section.title"), wide: true, render: () => <ServerTeam /> }],
  });
  return out;
}

/** The phone section strip: the active section centred in view, fades on the sides that scroll further. */
function useStrip(current: string) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const ul = ref.current;
    if (!ul) return;
    const edges = () => {
      const end = ul.scrollWidth - ul.clientWidth;
      ul.toggleAttribute("data-start", ul.scrollLeft > 1);
      ul.toggleAttribute("data-end", ul.scrollLeft < end - 1);
    };
    const on = ul.querySelector<HTMLElement>(`[data-sec="${current}"]`);
    if (on && ul.scrollWidth > ul.clientWidth) {
      const a = on.getBoundingClientRect();
      const b = ul.getBoundingClientRect();
      ul.scrollLeft += a.left + a.width / 2 - (b.left + b.width / 2);
    }
    edges();
    ul.addEventListener("scroll", edges, { passive: true });
    const ro = new ResizeObserver(edges);
    ro.observe(ul);
    return () => {
      ul.removeEventListener("scroll", edges);
      ro.disconnect();
    };
  }, [current]);
  return ref;
}

/** Настройки: поиск по подписям и пояснениям всех разделов; без поиска — выбранный раздел. */
export function SettingsView({ initial = "profile", titleId }: { initial?: string; titleId?: string }) {
  const { t } = useTranslation();
  // «Мои виды» — a page inside the «Виды записей» section, with the way back; MY_KINDS opens straight on it
  const [mine, setMine] = useState(initial === MY_KINDS);
  const sections = useSections(() => setMine(true));
  const [current, setCurrent] = useState(() => {
    const start =
      initial === "agents" || initial === "linking"
        ? "keeper"
        : initial === MY_KINDS
          ? "kinds"
          : initial === CLOUD_CHATS
            ? "connections"
            : initial === ONTOLOGY_LIBRARY || initial.startsWith(teamOf(""))
              ? "storage"
              : initial; // прежние разделы
    return sections.some((x) => x.id === start) ? start : "profile";
  });
  const [query, setQuery] = useState("");
  const strip = useStrip(current);
  // while the migration is open its own heading «Переезд из …» heads the page; «Кристаллы» stays for the screen reader
  const migrating = useMigrationOpen();
  const body = useRef<HTMLDivElement>(null);
  // a new section starts at its top: the scroll of the previous one would hide its first rows under the strip
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the shown section changes
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [current, mine]);
  const minePage = mine && !query && current === "kinds";
  const shown = useMemo(() => {
    const s = query.trim().toLowerCase();
    if (!s) return sections.filter((x) => x.id === current);
    return sections
      .map((x) => ({
        ...x,
        items: x.items.filter((it) => `${x.title} ${it.label} ${it.hint ?? ""}`.toLowerCase().includes(s)),
      }))
      .filter((x) => x.items.length);
  }, [sections, current, query]);
  return (
    <div className="setview">
      <nav className="setview__nav" aria-label={t("settings.sections")}>
        <input
          className="fld"
          type="search"
          aria-label={t("settings.search")}
          // the full words are the name; the column is too narrow for them as a placeholder
          placeholder={t("settings.search_short")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <ul ref={strip}>
          {sections.map((x) => (
            <li key={x.id}>
              <button
                type="button"
                className="setview__sec"
                data-sec={x.id}
                aria-current={!query && x.id === current ? "page" : undefined}
                onClick={() => {
                  setQuery("");
                  setCurrent(x.id);
                  setMine(false);
                }}
              >
                <Icon name={x.icon} />
                {x.title}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="setview__body" ref={body}>
        {!shown.length && <p className="muted">{t("settings.nothing")}</p>}
        {minePage && (
          <section className="settings__group setpage" aria-labelledby={titleId ?? "set-mine"}>
            <button type="button" className="setpage__back" onClick={() => setMine(false)}>
              <Icon name="chev" size={14} style={{ rotate: "180deg" }} />
              {t("catalogue.title")}
            </button>
            <h2 id={titleId ?? "set-mine"}>{t("kinds.title")}</h2>
            <Suspense fallback={<RegionState state="loading" />}>
              <KindDrawer />
            </Suspense>
          </section>
        )}
        {!minePage &&
          shown.map((x, i) => (
            <section
              key={x.id}
              className="settings__group"
              aria-labelledby={i === 0 && titleId ? titleId : `set-${x.id}`}
            >
              <h2
                id={i === 0 && titleId ? titleId : `set-${x.id}`}
                className={migrating && x.id === "storage" ? "sr-only" : undefined}
              >
                {x.title}
              </h2>
              {x.items.map((it) =>
                it.bare ? (
                  <div key={it.id}>{it.render()}</div>
                ) : it.wide ? (
                  <div key={it.id} className="settings__wide">
                    {it.titled && <h3 className="settings__sub">{it.label}</h3>}
                    {it.render()}
                  </div>
                ) : (
                  <Row key={it.id} label={it.label} info={it.info}>
                    {it.render()}
                  </Row>
                ),
              )}
            </section>
          ))}
      </div>
    </div>
  );
}
