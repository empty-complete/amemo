// A record the crystal holds already opens in its versions. Only a sole action gets the filled button.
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

export function PublishThere({
  items,
  cards,
  primary,
  busy,
  onLeave,
}: {
  items: There[];
  cards: There[];
  primary: boolean;
  busy: boolean;
  onLeave: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  if (!items.length && !cards.length) return null;
  return (
    <div className="teampub__there">
      <p>{t("team.publish.there")}</p>
      <ul aria-label={t("team.publish.there")}>
        {items.map((r) => (
          <li key={r.ref}>
            <span>{r.label || r.ref}</span>
            <Button
              size="sm"
              variant={primary && items.length === 1 ? "primary" : "ghost"}
              isDisabled={busy}
              onPress={() => {
                onLeave();
                void navigate({
                  to: "/atom/$ref",
                  params: { ref: atomRef(r.ref) },
                  search: { view: "versions" } as never,
                });
              }}
            >
              {t("team.publish.send_version")}
            </Button>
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
