// The last good copy and the reason the next one failed, in the same words here and in News.
import type { TFunction } from "i18next";
import { dayText } from "../../../ui/format";
import "./i18n/load";

export function lastCopy(at: string | null, t: TFunction, lang: string) {
  if (!at) return t("autoBackup.none");
  const now = new Date();
  const date = new Date(at);
  if (date <= now && now.getTime() - date.getTime() < 60_000) return t("autoBackup.now");
  const locale = lang.startsWith("en") ? "en-GB" : "ru";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const day =
    date.toDateString() === now.toDateString()
      ? t("autoBackup.today")
      : date.toDateString() === yesterday.toDateString()
        ? t("autoBackup.yesterday")
        : dayText(date, locale);
  return `${day}, ${date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}`;
}

export const backupFault = (t: TFunction, code: string, name?: string | null, fallback?: string) =>
  t(`autoBackup.${code}`, { name: name ?? "", defaultValue: fallback ?? t("autoBackup.not_written") });
