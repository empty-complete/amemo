// net-2: records whose version the crystal holds already are not published again: «Уже есть в кристалле: N», and
// «Отправить версию» opens «Версии» of the record, where the own text is sent as a version.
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

export function PublishThere({ items, onLeave }: { items: There[]; onLeave: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  if (!items.length) return null;
  return (
    <div className="teampub__there">
      <p>{t("team.publish.there", { count: items.length })}</p>
      <ul aria-label={t("team.publish.there", { count: items.length })}>
        {items.map((r) => (
          <li key={r.ref}>
            <span>{r.label || r.ref}</span>
            <Button
              size="sm"
              variant="ghost"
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
      </ul>
    </div>
  );
}
