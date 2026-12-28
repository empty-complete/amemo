// The one word of a row, with what the graph does not tell: the version that gave the record another kind.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { VersionGraph, VersionNode } from "../../api/queries/versions";
import { useKindVocab } from "../crystals/kindVocab";
import { kindQuery } from "../record/kindQuery";
import { kindLabel } from "../records/RecordLinks";
import { ownLine } from "./tree";
import { rowWord } from "./words";
import "./i18n/load";

export function useRowWord(graph: VersionGraph, recordRef: string) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const line = ownLine(graph, recordRef);
  const kinds = useKindVocab(line?.crystal?.id);
  const history = useQuery(kindQuery(recordRef)).data?.history ?? [];
  return (node: VersionNode) => {
    const change = history.find((e) => e.revision === node.n && (e.action === "set" || e.action === "auto"));
    const kind = change && node.line === line?.id ? kindLabel(kinds.data, change.after, lang) : "";
    return rowWord(t, lang, graph, recordRef, node, kind && t("versions.event.kind", { kind }));
  };
}
