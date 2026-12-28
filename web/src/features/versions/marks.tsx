// Small signs of another version outside the record page, in the main chunk: a mark in a list row or a search hit
// («новее», «ваша новее», «разошлись», «выведена» with the crystal in the title; the same record in another cloud
// crystal with another text — the icon alone) and one line in the map card that opens the screen «Версии».
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Icon } from "../../ui/icons";

type OtherVersion = components["schemas"]["OtherVersion"];
const TONE: Record<OtherVersion["state"], "wait" | "quiet"> = {
  newer: "wait",
  mine_newer: "quiet",
  apart: "wait",
  retired: "quiet",
  also: "quiet",
  other_text: "quiet",
};

/** In a row inside a link: an icon and a word, the crystal in the title; nothing focusable. */
export function RowVersionMark({ other }: { other?: OtherVersion | null }) {
  const { t } = useTranslation();
  if (!other) return null;
  // two cloud crystals hold this record with different texts: both rows stand (also), or the person joined them and
  // one row stands with a dot (other_text)
  if (other.state === "also" || other.state === "other_text") {
    const text = t(other.state === "also" ? "version.also_in" : "version.other_text", {
      crystal: other.crystal.name,
    });
    return (
      <span
        role="img"
        className="recmark recmark--row"
        data-tone={TONE[other.state]}
        data-dot={other.state === "other_text" || undefined}
        aria-label={text}
        title={text}
      >
        <Icon name="history" size={14} />
      </span>
    );
  }
  const word = t(`version.mark.${other.state}`);
  const tip = t("version.mark_tip", { crystal: other.crystal.name });
  return (
    <span className="recmark recmark--row" data-tone={TONE[other.state]} title={`${word}. ${tip}`}>
      <Icon name="history" size={14} />
      <span className="recmark__word">{word}</span>
    </span>
  );
}

/** Another cloud crystal holds this record with another text: as one row with it (folded) or beside it. */
function otherText(versions: components["schemas"]["RecordVersions"] | null | undefined) {
  const kin = (versions?.family ?? []).filter((k) => !k.apart && !k.same);
  const one = kin.find((k) => k.folded) ?? kin[0];
  const word = one?.folded ? "version.other_text" : "version.also_in";
  return one && { word, crystal: one.crystal_name ?? "" };
}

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
  const text = otherText(versions);
  const line = text
    ? t(text.word, { crystal: text.crystal })
    : other?.crystal && t("version.map_line", { crystal: other.crystal.name });
  if (!line) return null;
  return (
    <p className="mapcard__meta">
      <Link
        className="navlink"
        to="/atom/$ref"
        params={{ ref: recordRef }}
        search={{ view: "versions" } as never}
      >
        {line}
      </Link>
    </p>
  );
}
