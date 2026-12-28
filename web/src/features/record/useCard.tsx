// A document on the page of its record (atoms/FINAL 3.7): the pages and the size of its files, what stands under them,
// its closed lines, and its bibliography in writing. Each part comes when a document is opened.
import { useSearch } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { formatSize } from "../../ui/format";
import type { Began } from "../documents/card/CardFields";
import { useDocument } from "../documents/card/query";
import { FileState } from "../source/FileState";
import { cardOf, putCard } from "../write/card";
import type { Parts } from "../write/RecordForm";
import { ownService, type Rights } from "./rights";
import { bare } from "./SourcePage";
import type { Writing } from "./Ties";

const CardRows = lazy(() => import("../documents/card/CardRows"));
const CardLines = lazy(() => import("../documents/card/CardLines"));
const CardGroups = lazy(() => import("../documents/card/CardGroups"));
const CardFields = lazy(() => import("../documents/card/CardFields"));

type View = components["schemas"]["RecordView"];

/** Its file lies where it should: nothing is said of the place. */
const HERE = new Set(["in_place", "copy"]);

const late = (part: ReactNode) => <Suspense fallback={null}>{part}</Suspense>;

export function useCard(saved: View, rights: Rights, writing: boolean) {
  const { t, i18n } = useTranslation();
  const { ref } = saved;
  const payload = saved.payload as Record<string, unknown>;
  const document = rights.kind === "document";
  const cloud = !!rights.team.remote || rights.serverPage;
  // a card joined into another has none of its own any more: its page says where it went
  const asked = document && !!payload.bib && ownService(rights.session) && !saved.merge?.into;
  const card = useDocument(ref, asked);
  const { field } = useSearch({ strict: false });
  const began = useRef<(Began & { n?: number }) | null>(null);
  if (!writing) began.current = null;
  if (!document) return null;

  /** «4 страницы, 2,1 МБ» after the name of its file, or why the file is not here. */
  const about = (source: View["sources"][number]): ReactNode => {
    const file = card.data?.files.find((f) => f.object === bare(source.object));
    if (!file || source.quote) return null;
    if (file.state && !HERE.has(file.state)) return <FileState state={file.state} />;
    const pages = file.pages ? t("page.pages", { count: file.pages }) : "";
    return [pages, formatSize(file.size, i18n.language)].filter(Boolean).join(", ");
  };
  const may = rights.may && !cloud && !saved.away_at;
  /** The bibliography in the open editor. */
  const fields = (typed: Writing): Parts["card"] => {
    const { draft } = typed;
    // another base: the text was joined with what another wrote, and began anew
    if (!began.current || began.current.n !== draft.revision) {
      const stored = cardOf(payload);
      began.current = { n: draft.revision, stored, card: draft.card ?? stored };
    }
    const part = { typed, began: began.current, cloud, focus: field };
    // beside a shared text it is only read, as it was typed
    const shown = { ...payload };
    if (draft.card) putCard(shown, draft.card);
    return {
      read: late(<CardRows payload={shown} />),
      here: late(<CardFields {...part} place="here" />),
      all: late(<CardFields {...part} place="all" />),
      open: !!field,
    };
  };
  return {
    about,
    fields,
    /** Under the files, in reading. */
    lines: asked && late(<CardLines view={saved} may={may} />),
    /** Before the links. */
    groups: asked && late(<CardGroups recordRef={ref} highlights={!cloud} />),
    /** What «⋯» offers: a program or a registry writes only into a card of one's own crystal. */
    deeds: asked && may,
    /** The list of references leads here to a field that stands empty. */
    field: document ? field : undefined,
  };
}
export type CardPart = NonNullable<ReturnType<typeof useCard>>;
