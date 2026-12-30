import type { TFunction } from "i18next";
import { dayText } from "../../ui/format";
import { limitTime } from "../chat/jobState";
import { daysAgo } from "./rows";

/** «17:00», «5:00 PM». */
export function timeOf(at: string, language: string) {
  const hour = language.startsWith("en") ? "numeric" : "2-digit";
  return new Date(at).toLocaleTimeString(language, { hour, minute: "2-digit" });
}

/** When something comes: the hour, and on another day its date before it. */
export function hourOf(at: string, language: string, now = Date.now()) {
  const time = limitTime(new Date(at), language);
  return daysAgo(at, now) === 0 ? time : `${dayText(at, language, { month: "short" })}, ${time}`;
}

export function dayOf(t: TFunction, at: string, language: string) {
  const days = daysAgo(at);
  if (days === 0) return t("talk.today");
  return days === 1 ? t("talk.yesterday") : dayText(at, language);
}
