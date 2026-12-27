// The points of the keys of people (net-6; spec «Личность», «Строка состояния»): № 4 «Новый id: Анна» — for an
// administrator, an id waits for «Принять» (the first id of a member is quiet and gives no point); № 6 «Сохраните
// личный ключ» — the secret is open, a cloud crystal is connected and the day the key was made has passed; «Потом» hides
// it for 30 days, after the third time for good. The Profile row stays.
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { q } from "../../api/queries";
import { settingsWindow } from "../settings/store";
import { putPoint, takePoint } from "./points";

const SEEN = "amemo.team.ids_seen";
const LATER = "amemo.key.later";
const DAY = 86_400_000;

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

/** «Потом»: hidden for 30 days, after the third time for good. */
export function later(now = Date.now()) {
  const was = read<{ times?: number }>(LATER, {});
  write(LATER, { times: (was.times ?? 0) + 1, until: now + 30 * DAY });
}

export function laterHides(now = Date.now()): boolean {
  const was = read<{ times?: number; until?: number }>(LATER, {});
  return (was.times ?? 0) >= 3 || (was.until ?? 0) > now;
}

export function NewId() {
  const { t } = useTranslation();
  const list = useQuery({ ...q.crystals(), refetchInterval: 30_000, retry: false });
  const crystals = list.data?.crystals ?? [];
  useEffect(() => {
    const seen = read<Record<string, string>>(SEEN, {});
    for (const c of crystals) {
      const ids = c.remote?.role === "admin" ? c.remote.team?.ids : null;
      const id = `new_id:${c.id}`;
      const last = ids?.last ?? "";
      if (!ids || ids.waiting === 0 || !last || (seen[c.id] ?? "") >= last) {
        takePoint(id);
        continue;
      }
      putPoint({
        order: 4,
        id,
        label: t("statusbar.point.new_id", { name: ids.name ?? "" }),
        onPress: () => {
          write(SEEN, { ...read<Record<string, string>>(SEEN, {}), [c.id]: last });
          takePoint(id);
          settingsWindow.open("storage");
        },
      });
    }
  }, [crystals, t]);
  return null;
}

/** № 1 «Ноутбук ваш?»: a computer of this person on a server that this id has not vouched for; the answer is in the
 * Profile row. The second computer comes while this window is open, so the Profile is read again every minute (not
 * where it is refused: the page of a server). */
export function MinePoint() {
  const { t } = useTranslation();
  const me = useQuery({
    queryKey: ["identity"],
    queryFn: async () => data(await api.GET("/identity")),
    retry: false,
    staleTime: 60_000,
    refetchInterval: (query) => (query.state.status === "error" ? false : 60_000),
  });
  const ask = (me.data?.computers ?? []).find((c) => c.state === "ask");
  useEffect(() => {
    const id = "mine";
    if (!ask) {
      takePoint(id);
      return;
    }
    putPoint({
      order: 1,
      id,
      label: t("statusbar.point.mine", { name: ask.label || ask.key.slice(0, 4) }),
      onPress: () => settingsWindow.open("profile"),
    });
  }, [ask, t]);
  return null;
}

/** № 1 «Ваш id сделан на «Рабочий». Это вы?»: a server already names an id of this person made on another computer,
 * and this one has no key; the answer («Да», «Ввести» or «Сделать новый») is in the Profile row beside the full id. */
export function MadeOnPoint() {
  const { t } = useTranslation();
  const me = useQuery({
    queryKey: ["identity"],
    queryFn: async () => data(await api.GET("/identity")),
    retry: false,
    staleTime: 60_000,
  });
  const ask = (me.data?.asks ?? []).find((a) => a.kind === "made_on");
  const name = ask ? (ask.name ?? "") : null;
  useEffect(() => {
    const id = "made_on";
    if (name === null) {
      takePoint(id);
      return;
    }
    putPoint({
      order: 1,
      id,
      label: t("statusbar.point.made_on", { name }),
      onPress: () => settingsWindow.open("profile"),
    });
  }, [name, t]);
  return null;
}

/** № 6: only in the own amemo of the person (the Profile query answers there). */
export function SaveKeyPoint() {
  const { t } = useTranslation();
  const me = useQuery({
    queryKey: ["identity"],
    queryFn: async () => data(await api.GET("/identity")),
    retry: false,
    staleTime: 60_000,
  });
  const list = useQuery({ ...q.crystals(), retry: false });
  const cloud = (list.data?.crystals ?? []).some((c) => c.remote);
  const open = me.data?.key?.state === "open";
  const made = me.data?.key?.made;
  useEffect(() => {
    const id = "save_key";
    const madeAt = made ? new Date(made).getTime() : Number.NaN;
    const nextDay = !Number.isNaN(madeAt) && new Date().toDateString() !== new Date(madeAt).toDateString();
    if (!open || !cloud || !nextDay || laterHides()) {
      takePoint(id);
      return;
    }
    putPoint({
      order: 6,
      id,
      label: t("statusbar.point.save_key"),
      onPress: () => {
        takePoint(id);
        settingsWindow.open("profile");
      },
      aside: {
        label: t("statusbar.point.later"),
        onPress: () => {
          later();
          takePoint(id);
        },
      },
    });
  }, [open, cloud, made, t]);
  return null;
}
