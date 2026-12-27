// «Id: K7QF-2MXD-9TRA-H4WP-6BNC» in the form of the Profile, with the copy icon: two people compare exactly
// this text, so the page of a person and «Проверить» show and copy it, never the raw key id.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { useCopy } from "../../ui/useCopy";
import { shownId } from "../settings/identity/api";

export function CopyId({ id, children }: { id: string; children: ReactNode }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("signin.copy_failed"));
  return (
    <>
      {children}{" "}
      <IconButton
        icon="copy"
        label={t("signin.copy")}
        onPress={() => void copy(shownId(id), t("signin.copied"))}
      />
      <span role="status" className="people__muted">
        {message}
      </span>
    </>
  );
}
