import type { TFunction } from "i18next";
import type { components } from "../../api/schema";
import { agentName, creditName } from "../../ui/format";

export type ChangeEvent = components["schemas"]["ChangeEvent"];

/** The event that says a batch merged two records: the new text of the one that stays, or the link that leads the
 * other one to it. The rest of that batch are the links it carried over. */
export const isMerge = (e: ChangeEvent) =>
  (e.type === "revision" && !!e.merge) || (e.type === "link_created" && e.rel === "merged_into");

/** Событие одной строкой с действующим лицом: «Вы перенесли в «Архив»», «Новая запись: Extractor»,
 * «Проверено автоматически». me — агент сессии: свои действия — «Вы …». */
export function eventText(e: ChangeEvent, t: TFunction, lang = "ru", me?: string | null, whoText?: string) {
  // у решения проверки свой автор (reviewed_by): человек пакета к нему не относится
  const who =
    whoText ??
    (e.type === "review" ? agentName(e.reviewed_by ?? e.agent, lang) : agentName(e.agent, lang, e.person));
  const mine = !!me && (e.type === "review" ? (e.reviewed_by ?? e.agent) : e.agent) === me;
  const as = mine ? "you" : "they";
  const rel = e.rel ? t(`record.rel.${e.rel}`, { defaultValue: e.rel }) : "";
  if (isMerge(e)) return t(`changes.ev.${as}.merged`, { who });
  switch (e.type) {
    case "revision":
      if (e.credit)
        return t(e.revision === 1 ? "changes.ev.they.first" : "changes.ev.they.revision", {
          who: creditName(e.credit, t),
          n: e.revision,
        });
      return e.revision === 1
        ? t(`changes.ev.${as}.first`, { who })
        : t(`changes.ev.${as}.revision`, { who, n: e.revision });
    case "status": {
      if (e.status === "auto_verified") return t("changes.ev.auto_verified");
      return t(`changes.ev.${as}.status`, { who, status: e.status ? t(`status.${e.status}`) : "" });
    }
    case "review":
      return e.review_state === "accepted"
        ? t(`changes.ev.${as}.accepted`, { who })
        : e.review_state === "declined"
          ? t(`changes.ev.${as}.declined`, { who })
          : t(`changes.ev.${as}.review`, { who });
    case "folder":
      return e.to
        ? t(`changes.ev.${as}.moved`, { who, to: e.to.split("/").pop() })
        : t(`changes.ev.${as}.unfiled`, { who });
    case "link_created":
      return rel ? t(`changes.ev.${as}.linked_rel`, { who, rel }) : t(`changes.ev.${as}.linked`, { who });
    case "link_retired":
      return t(`changes.ev.${as}.unlinked`, { who });
    default:
      return String(e.type);
  }
}

/** The author of an event: the agent and the person the Author component shows. */
export function eventAuthor(e: ChangeEvent): {
  agent: string | null | undefined;
  person: ChangeEvent["person"] | null;
} {
  return e.type === "review"
    ? { agent: e.reviewed_by ?? e.agent, person: null }
    : { agent: e.agent, person: e.person };
}
