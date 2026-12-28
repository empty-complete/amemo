// Writes down what was opened, for «Недавние»: once its name is known, from the answers the page itself has asked for.
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import { type LangString, pickText } from "../../ui/lang";
import { nameOf, people } from "../people/api";
import { usePersonPage } from "../people/store";
import { useAuthors } from "./authors";
import { placeOf, recent, type Seen, seenKey } from "./recent";

/** Put away, refuted or joined with another: the search does not find such a record either. */
const AWAY = ["rejected", "deprecated", "superseded"];

/** Whose list it is: a base and a person, as with the tabs. */
export function useOwner(): string | undefined {
  const session = useQuery(q.session()).data;
  return session && JSON.stringify([session.base, session.agent]);
}

/** The thing of the open page: under this key it does not stand among the recent. */
export function useOpenThing(): { key: string | undefined; seen: Seen | null; gone: boolean } {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search = useRouterState({ select: (s) => s.location.search });
  const place = useMemo(() => placeOf(pathname, search), [pathname, search]);
  const of = place?.of;
  const id = place?.id ?? "";
  // nothing is asked for here: the page asks, this reads its answer
  const record = useQuery({ ...q.record(of === "record" ? id : ""), enabled: false });
  const object = useQuery({ ...q.object(of === "document" ? id : ""), enabled: false });
  const crystals = useQuery({ ...q.crystals(), enabled: false }).data?.crystals;
  const seen = useMemo((): Seen | null => {
    if (!place) return null;
    if (of === "record") {
      const view = record.data;
      const { label, kind } = (view?.payload ?? {}) as { label?: LangString; kind?: string };
      const name = pickText(label, lang);
      return view && name ? { of, id: view.ref, name, kind, crystal: view.crystal?.id } : null;
    }
    if (of === "document") {
      const name = object.data?.original_name ?? object.data?.url;
      const type = /\.([a-z0-9]{1,5})$/i.exec(object.data?.original_name ?? "")?.[1]?.toLowerCase();
      return name ? { of, id, name, kind: type } : null;
    }
    const crystal = crystals?.find((c) => c.id === (place.crystal ?? id));
    if (!crystal) return null;
    return { ...place, name: of === "folder" ? (id.split("/").at(-1) ?? id) : crystal.name };
  }, [place, of, id, record.data, object.data, crystals, lang]);
  const failed = of === "record" ? record.error : of === "document" ? object.error : null;
  return {
    key: seen ? seenKey(seen) : place ? seenKey(place) : undefined,
    seen,
    gone:
      (failed instanceof ApiError && [404, 410].includes(failed.status)) ||
      (of === "record" && AWAY.includes(record.data?.status ?? "")),
  };
}

export function Seeing() {
  const owner = useOwner();
  const { key, seen, gone } = useOpenThing();
  const who = usePersonPage();
  // the choice of authors is kept here while no window is open
  useAuthors();
  useEffect(() => {
    if (!owner || !key) return;
    if (gone) recent.drop(owner, key);
    else if (seen) recent.add(owner, seen);
  }, [owner, key, seen, gone]);
  // a person opens in a window of their own, not on a page
  const person = useQuery({ ...people.one(who ?? ""), enabled: false }).data;
  useEffect(() => {
    if (!owner || !who || !person) return;
    const name = nameOf(person);
    if (name) recent.add(owner, { of: "person", id: who, name });
  }, [owner, who, person]);
  return null;
}
