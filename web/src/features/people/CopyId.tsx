// The card, the comparison and the hand-over show and copy the same number as the Profile.
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { useCopy } from "../../ui/useCopy";
import { shownId } from "../settings/identity/api";

export function CopyId({ id, label }: { id: string; label?: string }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("signin.copy_failed"));
  const number = shownId(id);
  return (
    <>
      {label}{" "}
      <span className="people__number">
        <code>{number}</code>
        <IconButton
          icon="copy"
          label={t("signin.copy")}
          onPress={() => void copy(number, t("signin.copied"))}
        />
      </span>
      <span role="status" className="people__muted">
        {message}
      </span>
    </>
  );
}
