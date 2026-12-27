import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Icon, type IconName } from "../../ui/icons";

type State =
  | NonNullable<components["schemas"]["ObjectVersionView"]["state"]>
  // the file changed while it was read, the disk is not reachable, a cloud drive file is online only (lit-6)
  | "changing"
  | "no_access"
  | "not_downloaded"
  // a card from data only: a DOI, an address, an entry of a references file (lit-17a)
  | "no_file"
  // the file lies in Zotero, a cloud crystal holds it, or it was never on this computer (lit-34a joins)
  | "in_zotero"
  | "in_cloud"
  | "not_here";

const ICONS: Record<State, IconName> = {
  in_place: "tick",
  copy: "copy",
  not_found: "clock",
  changing: "refresh",
  no_access: "lock",
  not_downloaded: "cloudOff",
  no_file: "dash",
  no_place: "inbox",
  in_zotero: "zotero",
  in_cloud: "cloud",
  not_here: "minus",
};

/** Где лежит файл версии: на месте, копия, не найден. «Не найден» — тоном ожидания, не красным (П3.2). */
export function FileState({ state }: { state?: string | null }) {
  const { t } = useTranslation();
  // a state without a word of its own is not shown
  if (!state || !(state in ICONS)) return null;
  return (
    <span className={`file-state file-state-${state}`} data-state={state}>
      <Icon name={ICONS[state as State]} size={14} />
      {t(`source.state.${state}`)}
    </span>
  );
}
