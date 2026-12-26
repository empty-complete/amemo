// The point «Новый участник: Вера» (spec «Доступ», «Кто приглашает», «Строка состояния» № 5): for an administrator of
// a cloud crystal where members invite. The server names the last person who joined by a member's invitation
// (remote.team.joined, a number of its log row); this computer remembers the number it showed, and the point leads to
// the crystals where «Команда» is.
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { settingsWindow } from "../settings/store";
import { putPoint, takePoint } from "./points";

const SEEN = "amemo.team.joined_seen";
const ORDER = 5;

function seen(): Record<string, number> {
  try {
    const v = JSON.parse(window.localStorage.getItem(SEEN) ?? "{}");
    return v && typeof v === "object" ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function see(crystal: string, joined: number) {
  try {
    window.localStorage.setItem(SEEN, JSON.stringify({ ...seen(), [crystal]: joined }));
  } catch {
    // a full or closed storage: the point comes back next time, nothing else breaks
  }
}

export function NewMember() {
  const { t } = useTranslation();
  const list = useQuery({ ...q.crystals(), refetchInterval: 30_000, retry: false });
  const crystals = list.data?.crystals ?? [];
  useEffect(() => {
    const was = seen();
    for (const c of crystals) {
      const team = c.remote?.role === "admin" ? c.remote.team : null;
      const id = `new_member:${c.id}`;
      const joined = team?.joined;
      if (joined == null || (was[c.id] ?? 0) >= joined) {
        takePoint(id);
        continue;
      }
      putPoint({
        order: ORDER,
        id,
        label: t("statusbar.point.new_member", { name: team?.name ?? "" }),
        onPress: () => {
          see(c.id, joined);
          takePoint(id);
          settingsWindow.open("storage");
        },
      });
    }
  }, [crystals, t]);
  return null;
}
