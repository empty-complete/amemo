// «Настройки → Хранитель»: один агент на всё — разговор, связи, их проверка и фоновая работа.
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { useConnections } from "../chat/api";
import { BackgroundRows } from "./BackgroundRows";
import { ConnectionRows } from "./ConnectionRows";
import "./keeper.css";

export function KeeperSettings() {
  const { t } = useTranslation();
  const { query, owner, session } = useConnections();
  return (
    <div className="keeper-set">
      {session.isPending ? (
        <p role="status">{t("chat.loading")}</p>
      ) : !owner ? null : query.data ? (
        <ConnectionRows connections={query.data} />
      ) : (
        <p role="status">{query.error ? errorText(query.error, t("chat.offline")) : t("chat.loading")}</p>
      )}
      <BackgroundRows />
    </div>
  );
}
