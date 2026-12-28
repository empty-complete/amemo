import { useQueries } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";

type Source = { object: string; object_name?: string; edition_label?: string; identifier?: string };
const id = (s: Source) => s.object.replace(/^obj:/, "");
const known = (s: Source) => s.edition_label || s.object_name;

/** A source can arrive with just a file id. Ask once per missing name, even for several quotes. */
export function useDocumentNames(sources: readonly Source[]) {
  const { t } = useTranslation();
  const ids = [...new Set(sources.filter((s) => s.object && !known(s)).map(id))];
  const files = useQueries({ queries: ids.map((key) => ({ ...q.object(key), retry: false })) });
  const names = new Map(ids.map((key, i) => [key, files[i]?.data?.original_name || files[i]?.data?.url]));
  return (s: Source) => known(s) || (s.object && names.get(id(s))) || s.identifier || t("edit.source_card");
}
