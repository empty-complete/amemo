export type Family = "source" | "work" | "object";

type KindEntry = { code: string; family?: Family | null };

/** Семья вида — только из словаря видов службы (VocabEntry.family): цвет на плашках и узлах карты. Объект —
 * атом предустановленного вида семьи object. Вид без family и вид, которого ещё нет в словаре, — «работа». */
export function familyFrom(kinds: KindEntry[] | undefined, kind: string): Family {
  return kinds?.find((k) => k.code === kind)?.family ?? "work";
}
