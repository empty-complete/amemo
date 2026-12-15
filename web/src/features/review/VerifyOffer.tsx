// Предложение включить проверку записей Каталистом (спецификация 2026-12-15, раздел 1; по умолчанию выключено): там,
// где человек встречает очередь, — сколько черновиков Каталист может сверить с источником, одна фраза, что это даёт,
// и кнопка «Включить». Видит только владелец; пока не включено, ни один статус в базе не меняется.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { Icon } from "../../ui/icons";
import { useMaintenance, useMaintenanceActions } from "../maintenance/api";

export function VerifyOffer({ className }: { className?: string }) {
  const { t } = useTranslation();
  const m = useMaintenance();
  const act = useMaintenanceActions();
  const session = useQuery(q.session());
  const s = m.data;
  const n = s?.verification?.open_semantic ?? 0;
  if (!s || s.catalyst_verifies || n === 0 || session.data?.owner !== true) return null;
  return (
    <div className={className ? `verifyoffer ${className}` : "verifyoffer"} role="note">
      <Icon name="crystal" size={14} />
      <p>
        <strong>{t("review.offer", { n })}</strong> {t("review.offer_info")}
      </p>
      <button
        type="button"
        className="pillbtn"
        disabled={act.change.isPending}
        onClick={() => act.change.mutate({ catalyst_verifies: true })}
      >
        {t("review.offer_on")}
      </button>
    </div>
  );
}
