// Load the settings vocabulary with this section.
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { useConnections } from "../chat/api";
import { BrowserSettings } from "../chat/BrowserPanel";
import { BackgroundRows } from "./BackgroundRows";
import { ConnectionRows } from "./ConnectionRows";
import { CrystalPolicy } from "./CrystalPolicy";
import { Destinations } from "./Destinations";
import { ResourceSettings } from "./ResourceSettings";
import { TeamEntry } from "./TeamEntry";
import "../chat/dialogue-i18n/CatalystTexts";
import "./i18n/load";
import "./keeper.css";

export function KeeperSettings() {
  const { t } = useTranslation();
  const { query, owner, session, scope } = useConnections();
  return (
    <div className="keeper-set">
      {session.isPending ? (
        <p role="status">{t("chat.loading")}</p>
      ) : !owner ? null : query.data ? (
        <ConnectionRows connections={query.data} />
      ) : (
        <p role="status">{query.error ? errorText(query.error, t("chat.offline")) : t("chat.loading")}</p>
      )}
      {owner && <CrystalPolicy scope={scope} />}
      {owner && <Destinations scope={scope} />}
      {owner && <ResourceSettings scope={scope} />}
      {owner && <TeamEntry scope={scope} />}
      {owner && <BrowserSettings scope={scope} />}
      <BackgroundRows />
    </div>
  );
}
