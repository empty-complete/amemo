// The same record in another cloud crystal (net-2, RecordView.versions.family).
import type { components } from "../../api/schema";

type S = components["schemas"];

/** The one that holds another text: as one row with this record (folded) first, else one that stands beside it. */
export function otherKin(versions: S["RecordVersions"] | null | undefined): S["FamilyMember"] | undefined {
  const kin = (versions?.family ?? []).filter((k) => !k.apart && !k.same);
  return kin.find((k) => k.folded) ?? kin[0];
}
