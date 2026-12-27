import type { TFunction } from "i18next";
import type { Migration } from "../../api/queries/migrations";
import type { IconName } from "../../ui/icons";
import { CLOUD_CHATS } from "../settings/store";
import { type Crystal, linkState, type Remote } from "../team/state";
import { readable } from "../team/words";
import { percent, timeOf } from "./limits";
import type { Point } from "./points";

type Rule = [string, string, IconName, "retry" | "check" | "update" | "open" | null, string];
export const trouble = {
  1: ["read_only", "warn", "shield", null, "storage"],
  2: ["stopped", "warn", "warn", "retry", "storage"],
  3: ["update_failed", "warn", "warn", "retry", "updates"],
  4: ["unsent", "warn", "cloudOff", "retry", "storage"],
  5: ["apps", "warn", "cloud", "check", CLOUD_CHATS],
  6: ["partial", "warn", "warn", "retry", "storage"],
  7: ["no_connection", "muted", "cloudOff", "retry", "storage"],
  8: ["moving", "ink-2", "upload", null, "storage"],
  9: ["update_to", "ink", "download", "update", "updates"],
  10: ["point", "ink", "inbox", "open", ""],
} satisfies Record<number, Rule>;

export type Entry = {
  id: string;
  order: keyof typeof trouble;
  crystal?: Crystal;
  version?: string;
  moving?: Migration;
  point?: Point;
};

export function rank(r: Remote): Entry["order"] | null {
  switch (linkState(r)) {
    case "revoked":
    case "detached":
      return 1;
    case "other_server":
    case "history_changed":
    case "format_newer":
    case "conflict":
    case "ontology_changed":
      return 2;
    case "offline":
      return r.unsent ? 4 : 7;
    case "partial":
      return 6;
    case "in_sync":
    case "pending":
      return r.diverged || r.rejected ? 2 : null;
    default:
      return null;
  }
}

export function words(t: TFunction, e: Entry, lang: string, app: boolean) {
  const [key, tone, icon, deed, target] = trouble[e.order];
  const r = e.crystal?.remote;
  const name = e.crystal?.name;
  const { done = 0, total = 0 } = e.moving?.progress ?? {};
  const progress = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const count = r?.unsent ?? 0;
  const line =
    e.point?.label ?? t(`statusbar.${key}`, { version: e.version, count, percent: percent(progress) });
  const title = e.order === 4 ? t("statusbar.no_connection") : line;
  const head = e.moving
    ? t("statusbar.moving_to", { name: e.moving.crystal.name })
    : name
      ? `${name}: ${title}`
      : title;
  const short = name && [...name].length > 24 ? `${[...name].slice(0, 24).join("")}…` : name;
  const upper = (s: string) => s.charAt(0).toLocaleUpperCase(lang) + s.slice(1);
  const variants = name ? [`${short}: ${line}`, upper(line), upper(title)] : [line];
  const sentence = () => {
    switch (e.order) {
      case 1:
        return t("statusbar.cannot_change");
      case 2:
        if (r?.error && readable(r.error)) return r.error;
        return t(`team.state.${r?.state === "in_sync" ? "conflict" : r?.state}`, { defaultValue: "" });
      case 3:
        return t("statusbar.old_version");
      case 4:
        return t("statusbar.will_send", { count });
      case 7:
        return r?.synced_at ? t("statusbar.copy_at", { time: timeOf(r.synced_at) }) : "";
      case 8:
        return t("statusbar.moved", {
          done: done.toLocaleString(lang),
          total: total.toLocaleString(lang),
          count: total,
        });
      case 9:
        return t(app ? "statusbar.restart_app" : "statusbar.restart");
      default:
        return "";
    }
  };
  return {
    head,
    variants,
    label: name ? `${name}: ${line}` : line,
    sentence: sentence(),
    tone,
    icon,
    deed: deed && t(`statusbar.${deed}`),
    target,
    progress,
  };
}
