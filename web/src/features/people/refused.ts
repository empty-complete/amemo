// What a refusal about the own card says: the card window, «Это не я» and «Убрать» of the Profile read it
// here, so each code has the same words everywhere (tests/test_refusal_texts.py keeps the list of the codes).
import type { TFunction } from "i18next";
import { ApiError } from "../../api/errors";
import "./i18n/load";

const WORDS: Record<string, string> = {
  hidden_character: "people.card.hidden",
  name_too_long: "people.card.name_long",
  about_too_long: "people.card.about_too_long",
  site_too_long: "people.card.site_too_long",
  link_too_long: "people.card.link_too_long",
  later: "people.card.tomorrow",
  key_elsewhere: "people.card.elsewhere",
  shown: "people.card.shown",
};

/** given — a password was sent: a refusal without words of its own is about it. */
export function cardRefusal(e: unknown, t: TFunction, given: boolean): string {
  const code = e instanceof ApiError ? e.code : undefined;
  return t((code && WORDS[code]) || (given ? "people.card.wrong_password" : "people.failed"));
}
