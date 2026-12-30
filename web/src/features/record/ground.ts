import type { TFunction } from "i18next";

/** What a record rests on besides a document, in words. The person's own word needs none; what was only assumed and has
 * no source says so. */
export function groundOf(t: TFunction, basis: string | null | undefined, sources: number) {
  if (!basis || basis === "author") return null;
  const code = basis === "assumed" && !sources ? "none" : basis;
  return t(`record.basis.${code}`, { defaultValue: basis });
}
