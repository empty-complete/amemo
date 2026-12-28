// «Общие»: язык и вид, поиск и голос, клавиши и версия.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../../api/queries";
import { changeLocale, type Locale } from "../../../app/i18n";
import { registry } from "../../../app/registry-instance";
import { inApp } from "../../../app/shell/WindowControls";
import { applyTheme, readTheme, type Theme } from "../../../app/theme";
import {
  EFFECTS_LEVELS,
  type EffectsLevel,
  setEffectsChoice,
  useEffectsLevel,
} from "../../../ui/motion/effects";
import { MOD } from "../../../ui/platform";
import { Select } from "../../../ui/Select";
import { hasSpeech, speechSettings } from "../../speech/api";
import { SpeechSection, speechSummary } from "../../speech/SpeechSection";
import { UpdatesSection, VersionRow } from "../../updates/UpdatesSection";
import { Backup } from "../backup/Backup";
import { useNeeds } from "../needs";
import type { PageProps } from "../places";
import { Group, PageRow, Row, Switch } from "../Row";
import { SearchRows } from "../SearchRows";
import { CORE_PLUGINS, type CorePlugin, setCorePlugin, useCorePlugin } from "../store";

export function GeneralPage({ page, anchor, go }: PageProps) {
  if (page === "dictation") return <SpeechSection />;
  if (page === "keys") return <Keys />;
  return <Rows anchor={anchor} go={go} />;
}

function Rows({ anchor, go }: Pick<PageProps, "anchor" | "go">) {
  const { t } = useTranslation();
  const { met } = useNeeds();
  const shown = anchor === "version";
  return (
    <>
      <Group title={t("settings.g_look")}>
        <Row label={t("settings.language")}>
          <Language />
        </Row>
        <Row label={t("settings.theme")}>
          <ThemeSelect />
        </Row>
        <Row label={t("settings.effects")}>
          <EffectsSelect />
        </Row>
        {CORE_PLUGINS.map((id) => (
          <Row
            key={id}
            label={t(`settings.core.${id}`)}
            info={id === "map.home" && t("settings.map_hint")}
          >
            <CoreToggle id={id} />
          </Row>
        ))}
      </Group>
      <Group title={t("settings.g_search")}>
        {met.has("documents") && <SearchRows shown={anchor === "search"} />}
        {met.has("speech") && <DictationRow go={go} />}
      </Group>
      {met.has("own") && <Backup shown={anchor === "autobackup"} />}
      <Group title={t("settings.g_program")}>
        {!window.matchMedia?.("(pointer: coarse)").matches && (
          <PageRow label={t("settings.s_keys")} to="general/keys" onOpen={() => go("keys")} />
        )}
        {met.has("updates") ? <UpdatesSection shown={shown} /> : <VersionRow shown={shown} />}
      </Group>
    </>
  );
}

function DictationRow({ go }: Pick<PageProps, "go">) {
  const { t } = useTranslation();
  const state = useQuery(speechSettings).data;
  return (
    <PageRow
      label={t("speech.title")}
      value={state && speechSummary(state)}
      to="general/dictation"
      onOpen={() => go("dictation")}
    />
  );
}

export function Language() {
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

export function ThemeSelect() {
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
          {v === "system" ? t("settings.system") : t(`theme.${v}`)}
        </option>
      ))}
    </Select>
  );
}

/** Если выбор не сделан, действует системное «уменьшить движение». */
export function EffectsSelect() {
  const { t } = useTranslation();
  const level = useEffectsLevel();
  return (
    <Select label={t("settings.effects")} value={level} onChange={(v) => setEffectsChoice(v as EffectsLevel)}>
      {EFFECTS_LEVELS.map((v) => (
        <option key={v} value={v}>
          {t(`settings.animation.${v}`)}
        </option>
      ))}
    </Select>
  );
}

function CoreToggle({ id }: { id: CorePlugin }) {
  const { t } = useTranslation();
  const on = useCorePlugin(id);
  return <Switch label={t(`settings.core.${id}`)} checked={on} onChange={(v) => setCorePlugin(id, v)} />;
}

export const MapHome = () => <CoreToggle id="map.home" />;
export const MapRecord = () => <CoreToggle id="map.record" />;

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

/** Сочетание и то, что оно делает. */
type KeyRow = [keys: string, what: string];

/** «Клавиши»: команды плагинов и клавиши редактора — справкой. */
function Keys() {
  const { t, i18n } = useTranslation();
  const speech = hasSpeech(useQuery(q.session()).data);
  const lang = i18n.language.startsWith("en") ? "en" : "ru";
  // у браузера свои вкладки
  const pages: KeyRow[] = [
    [`${MOD}T`, t("menu.new_tab")],
    [`${MOD}W`, t("tabs.close")],
    [`${MOD}Shift+T`, t("settings.key_tab_back")],
    [`${MOD}Tab`, t("settings.key_tab_next")],
    [`${MOD}Shift+Tab`, t("settings.key_tab_previous")],
    [`${MOD}1–9`, t("settings.key_tab_number")],
    ["Alt+← →", t("settings.key_walk")],
  ];
  const groups: [string, KeyRow[]][] = [
    ...(inApp ? ([[t("tabs.title"), pages]] as [string, KeyRow[]][]) : []),
    [
      t("settings.keys_everywhere"),
      [
        [`${MOD}K`, t("nav.find")],
        // размер и меню окна есть только у программы: у браузера свои
        ...(inApp
          ? ([
              ["F10", t("nav.menu")],
              [`${MOD}+ − 0`, t("settings.key_sizes")],
            ] as KeyRow[])
          : []),
        ...[...registry.commands.values()].flatMap((c): KeyRow[] =>
          c.keys && !c.id.startsWith("amemo.tab") ? [[c.keys, c.title[lang]]] : [],
        ),
      ],
    ],
    [
      t("nav.quick"),
      [
        ["Enter", t("settings.key_send")],
        ["Shift+Enter", t("settings.key_line")],
        ["@", t("settings.key_mention")],
        ["#", t("settings.key_tag")],
        ["[[", t("settings.key_link")],
      ],
    ],
    [
      t("settings.keys_record"),
      [
        [`${MOD}E`, t("settings.key_edit")],
        ...(speech ? ([[`${MOD}R`, t("settings.key_voice")]] as KeyRow[]) : []),
        [`${MOD}Enter`, t("settings.key_save")],
        [`${MOD}\\`, t("settings.key_source")],
      ],
    ],
    [
      t("nav.news"),
      [
        ["J K", t("settings.key_news_rows")],
        ["Enter", t("settings.key_news_open")],
        ["1 2", t("settings.key_news_pair")],
        [`${MOD}Z`, t("settings.key_news_undo")],
      ],
    ],
  ];
  return (
    <>
      {groups.map(([title, rows]) => (
        <Group key={title} title={title}>
          <KeyTable rows={rows} />
        </Group>
      ))}
    </>
  );
}

function KeyTable({ rows }: { rows: KeyRow[] }) {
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
