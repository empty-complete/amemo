import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { menuStore } from "../../app/shell/menu";
import { Icon } from "../../ui/icons";
import { useProfileName } from "../settings/profile";
import { settingsWindow, useCorePlugin } from "../settings/store";

export function CaptureNav({ onChat }: { onChat: () => void }) {
  const { t } = useTranslation();
  const mapEnabled = useCorePlugin("sky.home");
  const { name } = useProfileName();
  const folders = useQuery(q.folders());
  const initial = Array.from(name)[0]?.toLocaleUpperCase();
  return (
    <nav className="capture-nav" aria-label={t("nav.sections")}>
      <div className="capture-nav__group">
        <Link to="/" search={{}} className="capture-nav__current">
          <Icon name="pencil" />
          {t("capture.workspace")}
        </Link>
        {mapEnabled && (
          <Link className="map-entry-desktop" to="/" search={{ view: "map" }}>
            <Icon name="mapNodes" />
            {t("sky.name")}
          </Link>
        )}
        <button type="button" className="capture-nav__keeper" aria-expanded={false} onClick={onChat}>
          <Icon name="chat" />
          {t("capture.chat")}
        </button>
      </div>
      <div className="capture-nav__group">
        <h2>{t("capture.library")}</h2>
        <Link to="/records">
          <Icon name="stack" />
          {t("folders.all")}
        </Link>
        <button type="button" onClick={() => menuStore.set(true)}>
          <Icon name="folder" />
          {t("folders.title")}
        </button>
        {folders.data?.folders.slice(0, 3).map((folder) => (
          <Link
            className="capture-nav__folder"
            key={folder.path}
            to="/records"
            search={{ folder: folder.path }}
          >
            <span>{folder.name}</span>
          </Link>
        ))}
      </div>
      <button
        className="profile-link"
        type="button"
        onClick={() => settingsWindow.open("profile")}
        aria-label={name ? `${name}, ${t("settings.profile")}` : t("settings.profile")}
      >
        <span className="profile-initial" aria-hidden="true" data-initial={initial}>
          {!initial && <Icon name="user" />}
        </span>
        <span>{name || t("settings.profile")}</span>
        <Icon name="chev" />
      </button>
    </nav>
  );
}
