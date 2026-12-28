// Another version of a record outside its page, in the main chunk: one line in the map card that opens «История».
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { otherKin } from "./kin";

/** The line of the map card: the record has a version in a cloud crystal, or another text in a second one. */
export function MapVersionLine({
  recordRef,
  versions,
}: {
  recordRef: string;
  versions?: components["schemas"]["RecordVersions"] | null;
}) {
  const { t } = useTranslation();
  const other = versions?.other;
  const kin = otherKin(versions);
  const line = kin
    ? t(kin.folded ? "version.other_text" : "version.also_in", { crystal: kin.crystal_name ?? "" })
    : other?.crystal && t("version.map_line", { crystal: other.crystal.name });
  if (!line) return null;
  return (
    <p className="mapcard__meta">
      <Link
        className="navlink"
        to="/atom/$ref"
        params={{ ref: recordRef }}
        search={{ view: "versions", ...(kin ? { step: "elsewhere" } : {}) } as never}
      >
        {line}
      </Link>
    </p>
  );
}
