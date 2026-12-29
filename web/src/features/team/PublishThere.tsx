// The records the crystal holds already: each opens in its versions. When it is the only thing to do here, its button
// stands in the foot of the window (PublishDialog).
import { Button } from "@heroui/react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { atomRef } from "../record/ref";

export type There = { ref: string; label: string };

/** The records of a preview (there) or of its refusal version_there (error extra there). */
export function thereOf(preview: { there?: There[] } | undefined, error: unknown): There[] {
  const e = error as { code?: string; extra?: { there?: unknown } } | null;
  if (e?.code === "version_there" && Array.isArray(e.extra?.there)) return e.extra.there as There[];
  return preview?.there ?? [];
}

/** Leaves the window for the versions of the record. */
export function useVersions(onLeave: () => void) {
  const navigate = useNavigate();
  return (ref: string) => {
    onLeave();
    void navigate({
      to: "/atom/$ref",
      params: { ref: atomRef(ref) },
      search: { view: "versions" } as never,
    });
  };
}

export function PublishThere({
  items,
  cards,
  alone,
  busy,
  onVersions,
}: {
  items: There[];
  cards: There[];
  /** The button is in the foot. */
  alone: boolean;
  busy: boolean;
  onVersions: (ref: string) => void;
}) {
  const { t } = useTranslation();
  if (!items.length && !cards.length) return null;
  return (
    <div className="teampub__there">
      <p>{t("team.publish.there")}</p>
      <ul aria-label={t("team.publish.there")}>
        {items.map((r) => (
          <li key={r.ref}>
            <span>{r.label || r.ref}</span>
            {!alone && (
              <Button size="sm" variant="outline" isDisabled={busy} onPress={() => onVersions(r.ref)}>
                {t("team.publish.send_version")}
              </Button>
            )}
          </li>
        ))}
        {cards.map((card) => (
          <li key={card.ref}>
            <span>{card.label || card.ref}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
