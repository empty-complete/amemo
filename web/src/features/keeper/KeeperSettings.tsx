// Load the settings vocabulary with this section.
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { useConnections } from "../chat/api";
import { BrowserSettings } from "../chat/BrowserPanel";
import { BackgroundRows } from "./BackgroundRows";
import { ConnectionRows } from "./ConnectionRows";
import { CrystalsRow } from "./CrystalsRow";
import { Destinations } from "./Destinations";
import { ResourceSettings } from "./ResourceSettings";
import { TeamEntry } from "./TeamEntry";
import "../chat/dialogue-i18n/CatalystTexts";
import "./i18n/load";
import "./keeper.css";

/** go — the way to a page of «Каталист»; without it (outside the settings) there is no row that leads on. */
export function KeeperSettings({ go }: { go?: (page: string) => void }) {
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
      {owner && go && <CrystalsRow go={go} />}
      {owner && <Destinations scope={scope} go={go} />}
      {owner && <ResourceSettings scope={scope} />}
      {owner && <TeamEntry scope={scope} />}
      {owner && <BrowserSettings scope={scope} />}
      <BackgroundRows />
    </div>
  );
}
