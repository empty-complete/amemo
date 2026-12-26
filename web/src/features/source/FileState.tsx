import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Icon, type IconName } from "../../ui/icons";

type State =
  | NonNullable<components["schemas"]["ObjectVersionView"]["state"]>
  // the file changed while it was read, the disk is not reachable, a cloud drive file is online only (lit-6)
  | "changing"
  | "no_access"
  | "not_downloaded";

const ICONS: Record<State, IconName> = {
  in_place: "tick",
  copy: "copy",
  not_found: "clock",
  changing: "refresh",
  no_access: "lock",
  not_downloaded: "cloudOff",
  no_place: "inbox",
};

/** Где лежит файл версии: на месте, копия, не найден. «Не найден» — тоном ожидания, не красным (П3.2). */
export function FileState({ state }: { state?: State | null }) {
  const { t } = useTranslation();
  if (!state) return null;
  return (
    <span className={`file-state file-state-${state}`} data-state={state}>
      <Icon name={ICONS[state]} size={14} />
      {t(`source.state.${state}`)}
    </span>
  );
}
