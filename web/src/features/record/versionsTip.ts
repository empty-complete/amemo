// The words of the versions icon of a record page (net-2): a record whose rows in two cloud crystals stand as one
// row with different texts says where the other text is; a row shown beside another of the same record says where
// that one is; otherwise the words of the own version as before.
import type { TFunction } from "i18next";
import type { components } from "../../api/schema";

type Versions = Pick<components["schemas"]["RecordVersions"], "dot" | "family">;

export function versionsTip(versions: Versions | null | undefined, t: TFunction): string {
  const kin = (versions?.family ?? []).filter((k) => !k.apart && !k.same);
  const folded = kin.find((k) => k.folded);
  if (folded) return t("version.other_text", { crystal: folded.crystal_name ?? "" });
  if (kin[0]) return t("version.also_in", { crystal: kin[0].crystal_name ?? "" });
  return versions?.dot ? t("version.icon_dot") : t("version.icon");
}
