import type { components } from "../../api/schema";
import { contextPayload, type Entry } from "./context";

export type RevisionOffer = components["schemas"]["RevisionOffer"];
export const revisionCommand = (s: string) =>
  /^\/deep_revision(?:\s|$)/i.test(s.trim()) ||
  /^(?:повтори полную ревизию|repeat (?:the )?full revision)$/i.test(s.trim());

export function revisionRequest(
  text: string,
  entries: readonly Entry[],
  mode: "full" | "incremental",
  language: "en" | "ru",
): components["schemas"]["RevisionPreviewRequest"] | null {
  let args = text.trim().replace(/^\/deep_revision\s*/i, "");
  const crystals: string[] = [];
  entries = entries.filter(
    (e) => !(e.kind === "source" && e.passive && !e.pinned),
  );
  for (const e of entries) {
    if (e.kind === "draft" || e.kind === "document") return null;
    if (e.kind !== "mention") continue;
    if (e.type === "crystal") {
      crystals.push(e.id);
      args = args.replace("&" + e.label, "");
    } else if (e.type === "atom" || e.type === "object") {
      args = args.replace("[[" + e.label + "]]", "").replace("@" + e.label, "");
    } else return null;
  }
  if (args.trim()) return null;
  const { scope } = contextPayload(text, entries);
  const atoms = scope.atoms ?? [];
  if (entries.length && !atoms.length && !crystals.length) return null;
  return {
    mode,
    language,
    scope: entries.length
      ? {
          crystals: crystals.length ? crystals : scope.crystals,
          atoms: atoms.length ? atoms : null,
        }
      : null,
    sources: entries.flatMap((e) =>
      e.kind === "source" && !e.wholeAtom ? [e.source] : [],
    ),
  };
}
