// What the page finds by itself, without the service: people, crystals and folders, deeds and places. And the rows of
// all things, also of those the service has found.
import { useQueries, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { recordMark } from "../../app/tabs/names";
import { familyFrom } from "../../ui/families";
import { besideTitle, formatValue, valueBesideTitle } from "../../ui/format";
import { langOf } from "../../ui/lang";
import { sortCrystals } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import { useTypedTitles } from "../drafts/typedTitles";
import { personPage } from "../people/store";
import { recordPath } from "../record/ref";
import { kindGroupOf, kindGroups } from "../records/kindGroups";
import { type Action, FIRST, FIRST_PAGES, findActions } from "./actions";
import { type Chip, toRecords } from "./chips";
import type { Page } from "./go";
import { begins } from "./lit";
import type { Met } from "./people";
import type { Seen } from "./recent";
import { foundLine, type Row } from "./rows";

type Folder = components["schemas"]["Folder"];
type FoundRecord = components["schemas"]["FoundRecord"];
type FoundDocument = components["schemas"]["FoundDocument"];
type Hit = components["schemas"]["SearchHit"];

const joined = (parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" · ");
/** Every folder of the tree, a folder before those in it. */
const flat = (tree: readonly Folder[]): Folder[] => tree.flatMap((f) => [f, ...flat(f.children)]);
const foldersIn = (all: { data?: components["schemas"]["FolderTree"] }[]) =>
  all.map((x) => flat(x.data?.folders ?? []));

export function useKnown({
  tab,
  letters,
  people,
  chips,
  actions,
}: {
  /** «Открыть в новой вкладке»: only what has a page of its own. */
  tab: boolean;
  /** Letters are typed: the folders are asked for. */
  letters: boolean;
  people: readonly Met[] | undefined;
  chips: readonly Chip[];
  actions: readonly Action[];
}) {
  const { t, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const router = useRouter();
  const given = useQuery(q.crystals()).data?.crystals;
  const crystals = useMemo(() => sortCrystals(given ?? [], lang), [given, lang]);
  const folders = useQueries({
    queries: crystals.map((c) => ({ ...q.folders({ crystal: c.id }), enabled: letters })),
    combine: foldersIn,
  });
  const vocab = useKindVocab().data;
  const kinds = useMemo(() => kindGroups(vocab, lang), [vocab, lang]);
  // a code is no name: until the names have come nothing stands there
  const kindOf = (code: string) => kindGroupOf(kinds, code)?.label ?? (kinds.length ? code : "");
  const markOf = (code: string) => recordMark(code, familyFrom(vocab, code));
  const titled = useTypedTitles();

  /** The list of records under the authors that are chosen for the whole program. */
  const list = (search: Page["search"]): Page => {
    const authors = chips.filter((c) => c.of === "author");
    return { to: "/records", search: { ...toRecords(authors), ...search } };
  };

  const crystal = (id: string, name: string, cloud: boolean): Row => ({
    id: `crystal:${id}`,
    icon: cloud ? "cloud" : "crystal",
    name,
    side: cloud ? t("find.cloud") : "",
    page: list({ crystal: id }),
  });
  /** «Стройка › Акты»: where the folder lies. */
  const folder = (within: string, name: string, path: string): Row => ({
    id: `folder:${within}/${path}`,
    icon: "folder",
    name: path.split("/").at(-1) ?? path,
    side: [name, ...path.split("/").slice(0, -1)].join(" › "),
    page: list({ crystal: within, folder: path }),
  });
  const person = ({ who, name, label = "" }: Pick<Met, "who" | "name" | "label">): Row => ({
    id: `person:${who}`,
    icon: "user",
    name,
    side: label,
    opens: true,
    run: () => personPage.open(who),
  });
  /** A file with a card opens as «Документы» opens it: on its card. */
  const document = (d: FoundDocument): Row => ({
    id: d.id,
    icon: "file",
    name: d.label,
    side: joined([d.type?.toUpperCase(), d.year]),
    slim: d.type?.toUpperCase(),
    page: d.crystal ? recordPath(`atm:${d.id}`) : { to: "/object/$id", params: { id: d.id } },
  });
  const action = (a: Action): Row => ({
    id: a.id,
    icon: a.icon ?? "chev",
    name: a.title[lang],
    side: besideTitle(a.title[lang], a.within),
    key: a.keys?.replace(/\+(?=.)/g, " "),
    on: a.on?.(),
    off: a.enabled ? !a.enabled() : false,
    page: a.page,
    run: () => void a.run({ navigate: (to) => void router.navigate({ to: to as never }) }),
  });
  /** What a chip says already, and the only crystal there is, are not said again in every row. */
  const record = (r: FoundRecord, under: readonly Chip[]): Row => {
    const one = (of: Chip["of"]) => under.filter((c) => c.of === of).length === 1;
    const name = titled(r).label;
    const kind = besideTitle(name, kindOf(r.kind));
    const crystal = crystals.length > 1 && !one("crystal") && besideTitle(name, r.crystal.name);
    return {
      id: r.ref,
      icon: markOf(r.kind),
      name,
      line: foundLine(name, r.place),
      side: joined([!one("kind") && kind, crystal]),
      slim: besideTitle(name, valueBesideTitle(name, formatValue(r.value, lang))) || kind,
      page: recordPath(r.ref),
    };
  };
  const byId = (id: string) => crystals.find((c) => c.id === id);

  return {
    record,
    /** A record with a like meaning, from the page of results of the service. */
    hit: ({ ref, label, kind = "", crystal = { id: "", name: "" }, value, place }: Hit): Row | null =>
      label ? record({ ref, label, kind, crystal, value, place }, []) : null,
    document,
    tag: (tag: string): Row => ({ id: `tag:${tag}`, icon: "tag", name: tag, page: list({ tag: [tag] }) }),
    /** One of the recent, with what it is at the right end; null — it is gone, or has no page for a new tab. */
    seen: (x: Seen): Row | null => {
      if (x.of === "record") {
        const { id, kind = "" } = x;
        const name = titled({ ref: id, label: x.name }).label;
        const side = besideTitle(name, kindOf(kind));
        return { id, icon: markOf(kind), name, side, page: recordPath(id) };
      }
      if (x.of === "document") return document({ id: x.id, label: x.name, type: x.kind ?? null, year: null });
      if (x.of === "person") {
        const met = people ? people.find((p) => p.who === x.id) : { who: x.id, name: x.name };
        return met ? { ...person(met), side: t("find.person") } : null;
      }
      const own = byId(x.crystal ?? x.id);
      if (!own) return null;
      return x.of === "crystal"
        ? { ...crystal(own.id, own.name, !!own.remote), side: t("find.by.crystal") }
        : { ...folder(own.id, own.name, x.id), side: t("find.folder") };
    },
    people: (s: string) =>
      (people ?? []).filter((p) => begins(p.name, s) || (!!p.label && begins(p.label, s))).map(person),
    crystals: (s: string) =>
      crystals
        .flatMap((c, i) => [
          crystal(c.id, c.name, !!c.remote),
          ...(folders[i] ?? []).map((f) => folder(c.id, c.name, f.path)),
        ])
        .filter((x) => begins(x.name, s)),
    actions: (s: string) => findActions(tab ? actions.filter((a) => a.page) : actions, s, lang).map(action),
    /** What stands before anything is typed. */
    firsts: () => (tab ? FIRST_PAGES : FIRST).flatMap((id) => actions.filter((a) => a.id === id)).map(action),
  };
}
