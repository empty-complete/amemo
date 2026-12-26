// The points of requests for access (net-14; spec «Доступ», «Строка состояния»): № 2 «Вас приняли: Кухня» — for the
// person who asked, it leads to the row of the request in Settings, Crystals; № 3 «Заявки: 2» — for an administrator,
// it leads to the crystals where «Команда» is. Both read only the own service: the requests of № 2 come from GET /asks
// (the service asks the far server of a waiting one at most every 5 minutes the first day, then every hour, however
// many windows read it), the number of № 3 from the last exchange (remote.team.asks). This computer remembers what it
// showed; a request answered or seen gives no point again.
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import { settingsWindow } from "../settings/store";
import { putPoint, takePoint } from "./points";

const ACCEPTED = "amemo.asks.accepted_seen";
const ASKS = "amemo.team.asks_seen";

function read<T>(key: string, empty: T): T {
  try {
    const v = JSON.parse(window.localStorage.getItem(key) ?? "null");
    return v && typeof v === "object" ? (v as T) : empty;
  } catch {
    return empty;
  }
}

function write(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // a full or closed storage: the point comes back next time
  }
}

export function AcceptedPoint() {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: ["asks"],
    queryFn: async () => data(await api.GET("/asks")).asks,
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
    retry: false,
  });
  const asks = list.data;
  useEffect(() => {
    if (!asks) return;
    const seen = read<string[]>(ACCEPTED, []);
    // an id is kept only while its request is accepted: one that went back to waiting points again at the next yes
    const kept = seen.filter((id) => asks.some((a) => a.id === id && a.state === "yes"));
    if (kept.length !== seen.length) write(ACCEPTED, kept);
    for (const a of asks) {
      const id = `accepted:${a.id}`;
      if (a.state !== "yes" || kept.includes(a.id)) {
        takePoint(id);
        continue;
      }
      putPoint({
        order: 2,
        id,
        label: t("statusbar.point.accepted", { crystal: a.name ?? a.url }),
        onPress: () => {
          write(ACCEPTED, [...read<string[]>(ACCEPTED, []), a.id]);
          takePoint(id);
          settingsWindow.open("storage");
        },
      });
    }
  }, [asks, t]);
  return null;
}

export function AsksPoint() {
  const { t } = useTranslation();
  const list = useQuery({ ...q.crystals(), refetchInterval: 30_000, retry: false });
  const crystals = list.data?.crystals ?? [];
  useEffect(() => {
    const seen = read<Record<string, number>>(ASKS, {});
    let lowered = false;
    for (const c of crystals) {
      const team = c.remote?.role === "admin" ? c.remote.team : null;
      const id = `asks:${c.id}`;
      const count = team?.asks ?? 0;
      // an answered, withdrawn or expired request lowers the number seen, so a new one after it points again
      if (count < (seen[c.id] ?? 0)) {
        seen[c.id] = count;
        lowered = true;
      }
      if (count === 0 || (seen[c.id] ?? 0) >= count) {
        takePoint(id);
        continue;
      }
      putPoint({
        order: 3,
        id,
        label: t("statusbar.point.asks", { count }),
        onPress: () => {
          write(ASKS, { ...read<Record<string, number>>(ASKS, {}), [c.id]: count });
          takePoint(id);
          settingsWindow.open("storage");
        },
      });
    }
    if (lowered) write(ASKS, seen);
  }, [crystals, t]);
  return null;
}
