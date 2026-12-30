import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { pickText } from "../../ui/lang";
import { useKindVocab } from "../crystals/kindVocab";
import { kindLabel } from "../records/RecordLinks";
import type { Draft } from "../write/proposal";
import { linksOver } from "../write/ties";
import { splitLinks } from "./Derived";
import { type Found, groups, type Shape, standing, type Words } from "./grouping";

type View = components["schemas"]["RecordView"];
export type Summary = components["schemas"]["RecordSummary"];

/** The words of the lines: of a relation from both ends, of a kind in the plural (FINAL 11.4). */
function useWords(view: View): Words {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const rels = useQuery(q.vocab("rel", view.crystal?.id));
  const kinds = useKindVocab(view.crystal?.id);
  const deviation = (view.payload as { kind?: string }).kind === "deviation";
  return {
    documents: t("page.documents"),
    other: t("page.other_links"),
    rel: (rel, incoming, many) => {
      if (rel === "supersedes" && !incoming && deviation) return t("page.was");
      if (rel === "answers" && incoming && many) return t("page.answers_many");
      const key = `page.${incoming ? "rel_in" : "rel"}.${rel}`;
      if (i18n.exists(key)) return t(key);
      const own = rels.data?.find((r) => r.code === rel);
      const text = pickText(incoming ? own?.inverse_label : own?.label, lang);
      return text ? text.charAt(0).toLocaleUpperCase(lang) + text.slice(1) : undefined;
    },
    kind: (code) =>
      i18n.exists(`page.kinds.${code}`) ? t(`page.kinds.${code}`) : kindLabel(kinds.data, code, lang),
  };
}

export interface Links {
  state: "wait" | "failed" | "ready";
  shape: Shape;
  /** The newest records that name this one: enough for a few rows. */
  first: Summary[];
  /** The records that have their place without a request. */
  stands: ReadonlySet<string>;
  words: Words;
  retry: () => void;
}

const NONE: Shape = { total: 0, few: true, lines: [], rest: [] };

/** The links and the mentions of a record in lines. values: the records its values stand in (absent: not known yet);
 * place: the thing of the grey line; typed: the text over the record with its links, writing: its editor is open, and
 * what was taken away stays to be struck. */
export function useGroups(
  view: View,
  place: string | undefined,
  values: readonly string[] | undefined,
  typed: Draft | null = null,
  writing = false,
): Links {
  const words = useWords(view);
  const links = useQuery(q.links(view.ref));
  const mentions = useQuery(q.mentions(view.ref));
  const split = useQuery(q.derived(view.ref));
  const failed = links.isError || mentions.isError;
  const retry = () => {
    if (links.isError) void links.refetch();
    if (mentions.isError) void mentions.refetch();
  };
  if (failed || !links.data || !mentions.data || !values || split.isPending) {
    const state = failed ? "failed" : "wait";
    return { state, shape: NONE, first: [], stands: new Set(), words, retry };
  }
  const found: Found = {
    self: view.ref,
    place,
    values,
    links: [...linksOver(links.data, typed, writing), ...splitLinks(split.data)],
    about: view.about ?? [],
    kinds: mentions.data.kinds ?? [],
    tags: (view.payload as { tags?: string[] }).tags ?? [],
  };
  let shape = groups(found, words);
  // a link added while one writes does not turn the few rows into closed lines under the hand
  if (writing && typed?.ties?.length && !shape.few) {
    const before = linksOver(links.data, { untied: typed.untied }, true);
    const { few } = groups({ ...found, links: [...before, ...splitLinks(split.data)] }, words);
    if (few) shape = { ...shape, few, lines: [...shape.lines, ...shape.rest], rest: [] };
  }
  return { state: "ready", shape, first: mentions.data.items, stands: standing(found), words, retry };
}
