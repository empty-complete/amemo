
import { useCallback } from "react";
import { useKindVocab } from "../features/crystals/kindVocab";
import { type Family, familyFrom } from "./families";

/** Семья вида по словарю службы; словарь — из кеша запросов, без запроса на каждую плашку. */
export function useFamily() {
  const kinds = useKindVocab();
  return useCallback((kind: string): Family => familyFrom(kinds.data, kind), [kinds.data]);
}
