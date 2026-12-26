// The lines «Документы» of the summary of a cloud crystal (lit-32, literature 10.9): cards changed by a machine never
// ask one by one. «Документы: 300 изменено» with «Отправить» sends them in one request, «Документы: 12 новее» with
// «Обновить» takes the cloud fields into my cards, «Нужно посмотреть: 3» counts the cards both sides changed in one
// field. Nothing when every card is the same.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { refreshVersions, versionsApi } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { atomRef } from "../record/ref";
import { versionError } from "./words";
import "../team/i18n/load";

type Documents = NonNullable<components["schemas"]["CrystalVersions"]["documents"]>;

export function DocumentLines({
  crystal,
  documents,
  onLeave,
}: {
  crystal: string;
  documents?: Documents;
  onLeave?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [listed, setListed] = useState(false);
  const [note, setNote] = useState("");
  const shown = documents ? documents.changed + documents.newer + documents.look : 0;
  const told = note && (
    <p className="vsum__note" role="status">
      {note}
    </p>
  );
  if (!documents || !shown) return told || null;

  const run = async (action: "send_cards" | "update_cards") => {
    setBusy(true);
    setNote("");
    try {
      const r = await versionsApi.apply(crystal, action);
      const done = t(action === "send_cards" ? "team.docs_cloud.sent" : "team.docs_cloud.taken", {
        count: r.done,
      });
      // a card the server did not take is counted, never silent (documents-pages-2)
      const skipped = r.skipped ? t("team.docs_cloud.skipped", { count: r.skipped }) : "";
      setNote(skipped ? `${done} ${skipped}` : done);
      refreshVersions(qc);
    } catch (e) {
      setNote(versionError(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ul className="vsum__rows" data-testid="document-lines">
        {documents.changed > 0 && (
          <li data-row="documents_changed">
            <span className="vsum__name">{t("team.docs_cloud.changed", { count: documents.changed })}</span>
            <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => void run("send_cards")}>
              {t("team.docs_cloud.do.send")}
            </Button>
          </li>
        )}
        {documents.newer > 0 && (
          <li data-row="documents_newer">
            <span className="vsum__name">{t("team.docs_cloud.newer", { count: documents.newer })}</span>
            <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => void run("update_cards")}>
              {t("team.docs_cloud.do.update")}
            </Button>
          </li>
        )}
        {documents.look > 0 && (
          <li data-row="documents_look">
            <span className="vsum__name">{t("team.docs_cloud.look", { count: documents.look })}</span>
            {/* the cards both sides changed: each opens its versions, where it is settled (10.9) */}
            {!!documents.look_cards?.length && !listed && (
              <Button size="sm" variant="ghost" onPress={() => setListed(true)}>
                {t("team.docs_cloud.do.show")}
              </Button>
            )}
            {listed && (
              <ul className="vsum__unsent" aria-label={t("team.docs_cloud.look", { count: documents.look })}>
                {documents.look_cards?.map((card) => (
                  <li key={card.ref}>
                    <Link
                      className="navlink"
                      to="/atom/$ref"
                      params={{ ref: atomRef(card.ref) }}
                      search={{ view: "versions" } as never}
                      onClick={onLeave}
                    >
                      {card.label || card.ref}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </li>
        )}
      </ul>
      {told}
    </>
  );
}
