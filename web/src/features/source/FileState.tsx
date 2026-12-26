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
  | "no_file";

const ICONS: Record<State, IconName> = {
  in_place: "tick",
  copy: "copy",
  not_found: "clock",
  changing: "refresh",
  no_access: "lock",
  not_downloaded: "cloudOff",
  no_file: "dash",
  no_place: "inbox",
};

/** Где лежит файл версии: на месте, копия, не найден. «Не найден» — тоном ожидания, не красным (П3.2). */
export function FileState({ state }: { state?: string | null }) {
  const { t } = useTranslation();
  // a state whose word comes with a later part (no place, no file, in Zotero, in a cloud crystal) is not shown yet
  if (!state || !(state in ICONS)) return null;
  return (
    <span className={`file-state file-state-${state}`} data-state={state}>
      <Icon name={ICONS[state as State]} size={14} />
      {t(`source.state.${state}`)}
    </span>
  );
}
