// «Настройки → Подключения» (спецификация 2026-12-15, часть 1): одна строка на программу — знак, имя, состояние
// значком и одной фразой, чем подключена, версии, последнее обращение и одно действие. Сверху — «Подключить всё».
// Не найденные программы свёрнуты; облачные чаты — отдельной группой с причиной.
import { Button } from "@heroui/react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { Icon, type IconName } from "../../ui/icons";
import { ProviderMark } from "../../ui/ProviderMark";
import { RegionState } from "../../ui/RegionState";
import { RelativeTime } from "../../ui/RelativeTime";
import { useCopy } from "../../ui/useCopy";
import { Window, WindowFoot } from "../../ui/Window";
import { CloudAsks } from "../cloud/CloudAsks";
import { CloudSection } from "../cloud/CloudSection";
import { AppMenu } from "../rights/AppMenu";
import { useSetsRights } from "../rights/rights";
import { useSeen } from "../rights/useSeen";
import { CLOUD_CHATS, useSettingsWindow } from "../settings/store";
import { RawDetails } from "../team/RawDetails";
import { readable } from "../team/words";
import {
  type ConnectionCheck,
  type ConnectionResult,
  type ConnectionRow,
  mainAction,
  markOf,
  toConnect,
  useConnectionActions,
  useConnections,
} from "./connections";
import { Outcome, Refusal } from "./Outcome";
import { openWizard } from "./wizardStore";
import "./i18n/load";
import "../write/write.css";
import "./connections.css";

const LOOK: Record<ConnectionRow["state"], [IconName, "ok" | "wait" | "bad" | "quiet"]> = {
  connected: ["check", "ok"],
  never_called: ["clock", "wait"],
  not_connected: ["dash", "quiet"],
  old_version: ["warn", "bad"],
  broken: ["cross", "bad"],
  manual_entry: ["pencil", "wait"],
  not_installed: ["dash", "quiet"],
  unavailable: ["lock", "quiet"],
};

/** The program works with amemo (connections.in_use). */
const LINKED: ConnectionRow["state"][] = ["connected", "never_called", "old_version"];

function statePhrase(row: ConnectionRow, t: (k: string) => string): string {
  if (row.state === "unavailable" && row.reason) return t(`connections.reason.${row.reason}`);
  // cloud access is open: the chat connects on its own side, by the block above the rows
  if (row.kind === "cloud" && row.state === "not_connected") return t("connections.cloud_ready");
  if (row.kind === "cloud" && row.state === "connected")
    return t(row.write ? "connections.cloud_writes" : "connections.cloud_reads");
  // «Обновите его» only where amemo can: the plugin of a Claude account is the person's
  if (row.state === "old_version" && !row.actions.includes("update_plugin"))
    return t("connections.check.old_version");
  return t(`connections.state.${row.state}`);
}

/** Two plugins of Claude Code go away in Claude Code, those of the account in the account. */
const problemKey = (id: string, problem: ConnectionRow["problems"][number]) =>
  id === "claude-code" && problem === "several_plugins"
    ? "connections.problem.several_code"
    : `connections.problem.${problem}`;

function ProgramRow({
  row,
  checked,
  all,
  inWsl,
  onChat,
}: {
  row: ConnectionRow;
  checked?: ConnectionCheck;
  /** The answer of «Подключить всё» about this row, whether its plugin was old then, and when it was pressed. */
  all?: { result: ConnectionResult; update: boolean; at: number };
  /** The program works with amemo inside WSL: its rights are the same ones, whatever this row says of Windows. */
  inWsl?: boolean;
  /** «Подключить чат» of a cloud chat: go to the block that connects it. */
  onChat?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const act = useConnectionActions();
  // a program that uses amemo has rights in crystals: what it lacks stands beside its state
  const seen = useSeen();
  const setsRights = useSetsRights();
  const linked = setsRights && row.kind === "agent" && LINKED.includes(row.state);
  const hasRights = linked || (setsRights && inWsl);
  const lacks = (linked && seen(row.id)) || [];
  // «Доступ открыт» of a cloud chat is not the minus of a program that is not connected
  const open = row.kind === "cloud" && row.state === "not_connected";
  const [icon, tone]: (typeof LOOK)[ConnectionRow["state"]] = open ? ["check", "quiet"] : LOOK[row.state];
  const action = row.kind === "agent" && row.installed ? mainAction(row) : null;
  // «Исправить» on a program that works: a part of amemo is missing or from another version
  const parts = row.actions.includes("fix") && row.state !== "broken" && !row.problems.length;
  const busy =
    (act.connect.isPending && act.connect.variables === row.id) ||
    (act.check.isPending && act.check.variables === row.id);
  const phrase = statePhrase(row, t);
  const leaves = row.actions.includes("disconnect");
  const [confirm, setConfirm] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [update, setUpdate] = useState(false);
  const left = act.disconnect.data?.results.find((r) => r.program === row.id);
  const run = () => {
    if (!action) return;
    if (action === "check") act.check.mutate(row.id);
    else if (row.conflict)
      setConfirm(true); // the person's own entry: show both texts before replacing it
    else {
      setUpdate(action === "update_plugin");
      act.connect.mutate(row.id);
    }
  };
  const check = checked ?? (act.check.data?.program === row.id ? act.check.data : undefined);
  const press = act.replace.submittedAt > act.connect.submittedAt ? act.replace : act.connect;
  const own = press.data?.results.find((r) => r.program === row.id);
  // the later press answers: the one of this row or «Подключить всё»
  const mine = own && press.submittedAt > (all?.at ?? 0) ? { result: own, update } : all;
  const done = mine?.result;
  // the last press did not reach the service or was refused: said in the row it was pressed in
  const refused = [act.connect, act.check, act.disconnect, act.replace].reduce((a, b) =>
    b.submittedAt > a.submittedAt ? b : a,
  ).error;
  return (
    <li className="conn__row" data-state={row.state}>
      <ProviderMark id={markOf(row.id)} size={32} />
      <div className="conn__main">
        <div className="conn__name">{row.name}</div>
        <p className="conn__state" data-tone={tone}>
          <Icon name={icon} size={13} />
          <span>{lacks.length ? [phrase.replace(/\.$/, ""), ...lacks].join(" · ") : phrase}</span>
        </p>
        {/* «Адрес» says nothing: the address stands right above */}
        {((row.way && row.way !== "address") || row.plugin_version) && (
          <p className="conn__meta muted">
            {row.way && row.way !== "address" && t(`connections.way.${row.way}`)}
            {row.plugin_version && (
              <>
                {" · "}
                {t("connections.versions", { plugin: row.plugin_version, amemo: row.amemo_version })}
              </>
            )}
          </p>
        )}
        {row.last_seen && (
          <p className="conn__meta muted">
            {t("connections.last_seen")} <RelativeTime at={row.last_seen} />
          </p>
        )}
        {row.problems.map((p) => (
          <p key={p} className="conn__problem" role="note">
            <Icon name="warn" size={13} />
            <span>{t(problemKey(row.id, p))}</span>
          </p>
        ))}
        {parts && (
          <p className="conn__problem" role="note">
            <Icon name="warn" size={13} />
            <span>{t("connections.parts")}</span>
          </p>
        )}
        {(parts || row.state === "broken") &&
          row.detail &&
          (readable(row.detail) ? (
            <p className="conn__detail muted">{row.detail}</p>
          ) : (
            <RawDetails text={row.detail} />
          ))}
        {row.state === "manual_entry" && row.paste && <PasteEntry text={row.paste} />}
        {/* once the file is made, the answer below says the same with its place */}
        {action === "plugin_zip" && done?.left !== "upload_plugin" && (
          <p className="conn__meta muted">{t("connections.upload_self")}</p>
        )}
        {row.actions.includes("switch_plugin") && (
          <div className="conn__switch">
            <p className="conn__meta muted">{t("connections.switch_note")}</p>
            <Button
              size="sm"
              variant="ghost"
              isPending={act.connect.isPending && act.connect.variables === row.id}
              onPress={() => {
                setUpdate(false);
                act.connect.mutate(row.id);
              }}
            >
              {t("connections.action.switch_plugin")}
            </Button>
          </div>
        )}
        {check &&
          (check.reason === "failed" ? (
            <Refusal said="check_failed" reason={check.detail} />
          ) : (
            <p className="conn__check" role="status" data-ok={check.ok}>
              {t(`connections.check.${check.reason}`)}
            </p>
          ))}
        {left &&
          (left.ok ? (
            <p className="conn__check" role="status" data-ok>
              {t("connections.disconnect.done")}
            </p>
          ) : (
            <Refusal said="not_disconnected" reason={left.error} />
          ))}
        {mine && <Outcome done={mine.result} update={mine.update} />}
        {refused && (
          <p className="conn__error" role="alert">
            {errorText(refused, t("region.offline"))}
          </p>
        )}
      </div>
      {confirm && row.conflict && (
        <ReplaceDialog
          name={row.name}
          conflict={row.conflict}
          busy={act.replace.isPending}
          onCancel={() => setConfirm(false)}
          onReplace={() =>
            act.replace.mutate(
              { program: row.id, shown: row.conflict?.hash ?? "" },
              { onSettled: () => setConfirm(false) },
            )
          }
        />
      )}
      {leaving && (
        <DisconnectDialog
          name={row.name}
          busy={act.disconnect.isPending}
          onCancel={() => setLeaving(false)}
          onDisconnect={() => act.disconnect.mutate(row.id, { onSettled: () => setLeaving(false) })}
        />
      )}
      <span className="conn__acts">
        {open && onChat && (
          <Button size="sm" variant="outline" onPress={() => onChat(row.id)} className="conn__act">
            {t("cloud.connect")}
          </Button>
        )}
        {action && (
          <Button
            size="sm"
            variant={action === "check" ? "outline" : "primary"}
            isPending={busy}
            onPress={run}
            className="conn__act"
          >
            {t(`connections.action.${action}`)}
          </Button>
        )}
        {(hasRights || leaves) && (
          <AppMenu
            name={row.name}
            who={hasRights ? row.id : undefined}
            leave={
              leaves ? { label: t("connections.disconnect.menu"), run: () => setLeaving(true) } : undefined
            }
          />
        )}
      </span>
    </li>
  );
}

/** A settings file with comments: amemo does not edit it; the entry to add by hand, with a copy button. */
function PasteEntry({ text }: { text: string }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("connections.copy_failed"));
  return (
    <div className="conn__paste">
      <p className="conn__meta muted">{t("connections.paste_hint")}</p>
      <pre className="conn__pre">{text}</pre>
      <div className="conn__top">
        <Button size="sm" variant="outline" onPress={() => void copy(text, t("connections.copied"))}>
          <Icon name="copy" />
          {t("connections.copy")}
        </Button>
        <span aria-live="polite" className="muted">
          {message}
        </span>
      </div>
    </div>
  );
}

/** Before amemo replaces an entry the person wrote: both texts side by side, nothing happens without «Заменить». */
function ReplaceDialog({
  name,
  conflict,
  busy,
  onCancel,
  onReplace,
}: {
  name: string;
  conflict: { theirs: string; ours: string; hash: string };
  busy: boolean;
  onCancel: () => void;
  onReplace: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Window
      title={t("connections.replace.title", { name })}
      describedBy="connrep-text"
      busy={busy}
      onOpenChange={(open) => !open && onCancel()}
    >
      <p id="connrep-text">{t("connections.replace.text")}</p>
      <p className="conn__meta muted">{t("connections.replace.theirs")}</p>
      <pre className="conn__pre">{conflict.theirs}</pre>
      <p className="conn__meta muted">{t("connections.replace.ours")}</p>
      <pre className="conn__pre">{conflict.ours}</pre>
      <WindowFoot>
        <Button variant="ghost" onPress={onCancel} isDisabled={busy}>
          {t("connections.replace.cancel")}
        </Button>
        <Button autoFocus isPending={busy} onPress={onReplace}>
          {t("connections.replace.do")}
        </Button>
      </WindowFoot>
    </Window>
  );
}

/** «Отключить {name}?»: amemo removes only its own entries; the backup copy of the file stays. */
function DisconnectDialog({
  name,
  busy,
  onCancel,
  onDisconnect,
}: {
  name: string;
  busy: boolean;
  onCancel: () => void;
  onDisconnect: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Window
      title={t("connections.disconnect.title", { name })}
      describedBy="conndis-text"
      busy={busy}
      onOpenChange={(open) => !open && onCancel()}
    >
      <p id="conndis-text">{t("connections.disconnect.text")}</p>
      <WindowFoot>
        <Button variant="ghost" onPress={onCancel} isDisabled={busy}>
          {t("connections.disconnect.cancel")}
        </Button>
        <Button autoFocus variant="danger" isPending={busy} onPress={onDisconnect}>
          {t("connections.disconnect.do")}
        </Button>
      </WindowFoot>
    </Window>
  );
}

export function ConnectionsSection() {
  const { t } = useTranslation();
  const list = useConnections();
  const act = useConnectionActions();
  const [folded, setFolded] = useState(true);
  /** Rows whose plugin was old when «Подключить всё» was pressed. */
  const [old, setOld] = useState<string[]>([]);
  // opened from the status-bar cloud icon: the block «Облачные чаты» is at the end of a long list — show it once
  const target = useSettingsWindow();
  const scrolled = useRef(false);
  const cloudHead = useRef<HTMLHeadingElement>(null);
  const scrollToCloud = (el: HTMLHeadingElement | null) => {
    cloudHead.current = el;
    if (!el || target !== CLOUD_CHATS || scrolled.current) return;
    scrolled.current = true;
    el.scrollIntoView?.({ block: "start" });
  };
  // «Подключить чат» of a row leads to the block above the rows, to the button that connects this very chat
  const toCloud = (id: string) => {
    const head = cloudHead.current;
    const find = (chat: string) => head?.parentElement?.querySelector<HTMLElement>(`[data-chat="${chat}"]`);
    head?.scrollIntoView?.({ block: "start" });
    (find(id) ?? find("other"))?.focus({ preventScroll: true });
  };
  if (list.error)
    return (
      <RegionState
        state="error"
        message={errorText(list.error, t("region.offline"))}
        retry={() => void list.refetch()}
      />
    );
  if (!list.data) return <RegionState state="loading" />;
  const { programs: rows, families } = list.data;
  const inWsl = (id: string) =>
    families.some((f) =>
      f.places.some((p) => p.kind === "wsl" && p.program === id && p.menu.includes("crystals")),
    );
  const found = rows.filter((r) => r.kind === "agent" && r.installed);
  const missing = rows.filter((r) => r.kind === "agent" && !r.installed);
  const cloud = rows.filter((r) => r.kind === "cloud");
  const connectAll = () => {
    setOld(rows.filter((r) => r.actions.includes("update_plugin")).map((r) => r.id));
    act.connect.mutate("all");
  };
  const answerOf = (id: string) => {
    const result = act.connect.data?.results.find((r) => r.program === id);
    return result && { result, update: old.includes(id), at: act.connect.submittedAt };
  };
  return (
    <div className="conn">
      <CloudAsks />
      <div className="conn__top">
        {/* nothing to connect — no primary button that would do nothing */}
        {toConnect(rows).length > 0 && (
          <Button isPending={act.connect.isPending && act.connect.variables === "all"} onPress={connectAll}>
            <Icon name="link" />
            {t("connections.connect_all")}
          </Button>
        )}
        <Button variant="outline" onPress={openWizard}>
          {t("connections.wizard_open")}
        </Button>
      </div>
      {list.data.autostart === false && (
        <p className="conn__problem" role="note">
          <Icon name="info" size={13} />
          <span>{t("connections.no_autostart")}</span>
        </p>
      )}
      {act.connect.error && (
        <p className="conn__error" role="alert">
          {errorText(act.connect.error, t("region.offline"))}
        </p>
      )}
      <ul className="conn__list" aria-label={t("connections.found")}>
        {found.map((r) => (
          <ProgramRow key={r.id} row={r} all={answerOf(r.id)} inWsl={inWsl(r.id)} />
        ))}
        {!found.length && <li className="muted">{t("connections.none_found")}</li>}
      </ul>
      {missing.length > 0 && (
        <div className="conn__fold">
          <button
            type="button"
            className="conn__foldbtn"
            aria-expanded={!folded}
            onClick={() => setFolded((v) => !v)}
          >
            <Icon name={folded ? "chev" : "down"} size={13} />
            {t("connections.missing", { count: missing.length })}
          </button>
          {!folded && (
            <ul className="conn__list">
              {missing.map((r) => (
                <ProgramRow key={r.id} row={r} inWsl={inWsl(r.id)} />
              ))}
            </ul>
          )}
        </div>
      )}
      <h3 className="settings__sub conn__sub" ref={scrollToCloud}>
        {t("connections.cloud")}
      </h3>
      {/* один блок «Облачные чаты»: доступ, «Подключить чат», адрес, выданный доступ; просьбы — наверху */}
      <CloudSection />
      <ul className="conn__list" aria-label={t("connections.cloud")}>
        {cloud.map((r) => (
          <ProgramRow key={r.id} row={r} onChat={toCloud} />
        ))}
      </ul>
    </div>
  );
}
