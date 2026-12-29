import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Select } from "../../ui/Select";
import { Row, Switch } from "../settings/Row";
import "./i18n/load";

export function ExportOptions({
  purpose,
  files,
  onPurpose,
  onFiles,
  disabled,
  children,
}: {
  purpose: string;
  files: boolean;
  onPurpose: (value: string) => void;
  onFiles: (value: boolean) => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Row label={t("transfer.purpose")}>
        <Select label={t("transfer.purpose")} value={purpose} onChange={onPurpose} disabled={disabled}>
          <option value="amemo">amemo</option>
          <option value="obsidian">Obsidian</option>
          <option value="read">{t("transfer.read")}</option>
        </Select>
      </Row>
      {children}
      <Row label={t("transfer.files")}>
        <Switch label={t("transfer.files")} checked={files} onChange={onFiles} disabled={disabled} />
      </Row>
    </>
  );
}
