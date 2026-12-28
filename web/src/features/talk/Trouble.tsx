import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cure } from "../../api/errors";
import { IconButton } from "../../ui/IconButton";
import type { IconName } from "../../ui/icons";
import { Says } from "./Bubble";

/** «Обновить», where a new load of the page is what helps (ui/Cure.tsx); the banner of the shell steps back. */
export function Reload() {
  const { t } = useTranslation();
  return (
    <button type="button" className="tbtn reload-page" onClick={() => window.location.reload()}>
      {t("region.reload")}
    </button>
  );
}

/** Why something cannot be shown, and the one deed that helps; against a missing right there is none. */
export function Refused({ text, children }: { text: string; children: ReactNode }) {
  const help = cure(text);
  return (
    <Says bad alert act={help === "reload" ? <Reload /> : help === "retry" && children}>
      {text}
    </Says>
  );
}

/** The talk itself cannot be shown. */
export function Trouble({
  text,
  icon,
  label,
  press,
}: {
  text: string;
  icon: IconName;
  label: string;
  press: () => void;
}) {
  return (
    <p className="talk__wait">
      <Refused text={text}>
        <IconButton className="tic" icon={icon} label={label} placement="top" onPress={press} />
      </Refused>
    </p>
  );
}
