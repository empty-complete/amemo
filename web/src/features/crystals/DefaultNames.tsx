// The default names of the own crystals follow the language of the screen (POST /crystals/defaults).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { crystalApi, refreshCrystals } from "../../api/queries/crystals";
import { localeChosen } from "../../app/i18n";

/** The default names of the own crystals (the main one, «Входящие», «От агентов», «Каталист») follow the language of
 * the screen: at start and after the choice in Settings. Only the person of their own app; a renamed crystal stays. */
export function DefaultNames() {
  const session = useQuery(q.session());
  const { i18n } = useTranslation();
  const qc = useQueryClient();
  const own = !!(session.data?.local && session.data.agent.startsWith("person:") && !session.data.role);
  const lang = i18n.language.startsWith("en") ? "en" : "ru";
  useEffect(() => {
    // a browser without a choice shows English by itself: it does not rename the crystals of the base
    if (!own || !localeChosen()) return;
    crystalApi.defaults(lang).then(
      (renamed) => renamed.length > 0 && refreshCrystals(qc),
      () => undefined,
    );
  }, [own, lang, qc]);
  return null;
}
