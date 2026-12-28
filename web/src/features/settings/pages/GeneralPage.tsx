// «Общие»: язык и вид, поиск и голос, клавиши и версия.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../../api/errors";
import { q } from "../../../api/queries";
import { changeLocale, type Locale } from "../../../app/i18n";
import { inApp } from "../../../app/shell/WindowControls";
import { groups } from "../../../app/shortcuts";
import { applyTheme, readTheme, type Theme } from "../../../app/theme";
import {
  EFFECTS_LEVELS,
  type EffectsLevel,
  setEffectsChoice,
  useEffectsLevel,
} from "../../../ui/motion/effects";
import { RegionState } from "../../../ui/RegionState";
import { Select } from "../../../ui/Select";
import { byTouch } from "../../field/keys";
import { speechSettings } from "../../speech/api";
import { SpeechSection, speechSummary } from "../../speech/SpeechSection";
import { UpdatesSection, VersionRow } from "../../updates/UpdatesSection";
import { Backup } from "../backup/Backup";
import { useNeeds } from "../needs";
import type { PageProps } from "../places";
import { Gray, Group, PageRow, Row, Switch } from "../Row";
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
  const session = useQuery(q.session());
  const waiting = session.isPending;
  if (!session.data && session.isError) {
    const offline = session.error instanceof ApiError && session.error.status === 0;
    return (
      <RegionState
        state="error"
        message={t(offline ? "region.offline" : "autoBackup.unread")}
        retry={offline ? undefined : () => void session.refetch()}
      />
    );
  }
  return (
    <>
      <Group title={t("settings.g_look")}>
        <Row label={t("settings.language")}>
          {waiting ? <Gray /> : <Language />}
        </Row>
        <Row label={t("settings.theme")}>
          {waiting ? <Gray /> : <ThemeSelect />}
        </Row>
        <Row label={t("settings.effects")}>
          {waiting ? <Gray /> : <EffectsSelect />}
        </Row>
        {CORE_PLUGINS.map((id) => (
          <Row key={id} label={t(`settings.core.${id}`)} info={id === "map.home" && t("settings.map_hint")}>
            {waiting ? <Gray of="switch" /> : <CoreToggle id={id} />}
          </Row>
        ))}
      </Group>
      <Group title={t("settings.g_search")}>
        {waiting ? (
          <Row label={t("docset.search")}>
            <Gray of="switch" />
          </Row>
        ) : (
          met.has("documents") && <SearchRows shown={anchor === "search"} />
        )}
        {waiting ? (
          <Row label={t("speech.title")}>
            <Gray />
          </Row>
        ) : (
          met.has("speech") && <DictationRow go={go} />
        )}
      </Group>
      {waiting ? (
        <Group title={t("autoBackup.title")}>
          <Row label={t("autoBackup.on")}>
            <Gray of="switch" />
          </Row>
        </Group>
      ) : (
        met.has("own") && <Backup shown={anchor === "autobackup"} />
      )}
      <Group title={t("settings.g_program")}>
        {!byTouch() && (
          <PageRow label={t("settings.s_keys")} to="general/keys" onOpen={() => go("keys")} />
        )}
        {waiting ? (
          <>
            <Row label={t("updates.row")}>
              <Gray />
            </Row>
            <Row label={t("updates.auto")}>
              <Gray of="switch" />
            </Row>
          </>
        ) : met.has("updates") ? (
          <UpdatesSection shown={shown} />
        ) : (
          <VersionRow shown={shown} />
        )}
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

/** Обозначения те же, что в меню и в обработчиках клавиатуры. */
function Keys() {
  const { t } = useTranslation();
  const { met } = useNeeds();
  return (
    <>
      {Object.entries(groups).map(([group, entries]) => {
        if (group === "catalyst" && !met.has("catalyst")) return null;
        const rows = Object.entries(entries).flatMap(([id, entry]): KeyRow[] => {
          if ((entry.appOnly && !inApp) || (id === "voice" && !met.has("speech"))) return [];
          return [[entry.keys, t(`shortcut.${id}`)]];
        });
        if (!rows.length) return null;
        return (
          <Group key={group} title={t(`shortcut.group.${group}`)} dense>
            <KeyTable rows={rows} />
          </Group>
        );
      })}
    </>
  );
}

function KeyTable({ rows }: { rows: KeyRow[] }) {
  const { t } = useTranslation();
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
                    {i > 0 && keys.startsWith("G ") && <span>{t("shortcut.then")}</span>}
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
