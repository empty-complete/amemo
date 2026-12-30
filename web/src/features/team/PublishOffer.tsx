// A team record that refers to a personal one is refused (cross_crystal): instead of only failing, the editor names
// the personal record and offers to publish it to the crystal.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { type LangString, pickText } from "../../ui/lang";
import { PublishDialog } from "./lazy";

const CROSS = /cross_crystal: (?:the record )?((?:atm|ent):[0-9a-f-]{36})/;

/** The personal record a refusal names, or null. */
export function crossRef(messages: string[]): string | null {
  for (const m of messages) {
    const hit = m.match(CROSS);
    if (hit?.[1]) return hit[1].replace(/^ent:/, "atm:");
  }
  return null;
}

export function PublishOffer({ recordRef }: { recordRef: string }) {
  const { t, i18n } = useTranslation();
  const rec = useQuery(q.record(recordRef));
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState("");
  const label =
    pickText((rec.data?.payload as { label?: LangString } | undefined)?.label, i18n.language) || recordRef;
  return (
    <div className="puboffer">
      <p>{t("team.publish.link_offer", { label })}</p>
      {done ? (
        <p role="status">{done}</p>
      ) : (
        <Button size="sm" variant="ghost" onPress={() => setOpen(true)}>
          <Icon name="upload" />
          {t("team.publish.link_do")}
        </Button>
      )}
      <Leaving>
        {open && (
          <Suspense fallback={null}>
            <PublishDialog refs={[recordRef]} label={label} onClose={() => setOpen(false)} onDone={setDone} />
          </Suspense>
        )}
      </Leaving>
    </div>
  );
}
