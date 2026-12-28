// The kinds in the settings: the list, the choice for «@», the page of a kind and its name on top read the same ones.
import { useQuery } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { useNeeds } from "../settings/needs";

/** Those of all own crystals, each once, for the person of an own computer and for who may change kinds on a team
 * server; for the others there — those of its crystal, only to read. */
export function useKindList() {
  const { met, known } = useNeeds();
  const whole = met.has("home") || met.has("kinds");
  const kinds = q.templates("atom", undefined, whole ? "library" : undefined);
  return useQuery({ ...kinds, enabled: known, staleTime: 0 });
}
