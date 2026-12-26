// Small signs of another version outside the record page, in the main chunk: a mark in a list row or a search hit
// («новее», «ваша новее», «разошлись», «выведена» with the crystal in the title) and one line in the map card that
// opens the screen «Версии».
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
};

/** In a row inside a link: an icon and a word, the crystal in the title; nothing focusable. */
export function RowVersionMark({ other }: { other?: OtherVersion | null }) {
  const { t } = useTranslation();
  if (!other) return null;
  const word = t(`version.mark.${other.state}`);
  const tip = t("version.mark_tip", { crystal: other.crystal.name });
  return (
    <span className="recmark recmark--row" data-tone={TONE[other.state]} title={`${word}. ${tip}`}>
      <Icon name="history" size={14} />
      <span className="recmark__word">{word}</span>
    </span>
  );
}

/** The line of the map card: the record has a version in a cloud crystal. */
export function MapVersionLine({
  recordRef,
  versions,
}: {
  recordRef: string;
  versions?: components["schemas"]["RecordVersions"] | null;
}) {
  const { t } = useTranslation();
  const other = versions?.other;
  if (!other?.crystal) return null;
  return (
    <p className="mapcard__meta">
      <Link
        className="navlink"
        to="/atom/$ref"
        params={{ ref: recordRef }}
        search={{ view: "versions" } as never}
      >
        {t("version.map_line", { crystal: other.crystal.name })}
      </Link>
    </p>
  );
}
