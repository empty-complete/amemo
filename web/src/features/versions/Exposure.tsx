// Before cloud text goes into a personal record: if a chat or the Catalyst reads the personal crystal but not the
// cloud one, the confirmation names them (spec «Что уходит на сервер», the last point).
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import type { VersionExposure } from "../../api/queries/versions";
import { Icon } from "../../ui/icons";

export const needsExposure = (x: VersionExposure | undefined) => !!x && (x.chats.length > 0 || x.catalyst);

export function Exposure({
  exposes,
  crystal,
  busy,
  onOk,
  onCancel,
}: {
  exposes: VersionExposure | undefined;
  crystal: string;
  busy?: boolean;
  onOk: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const names = [
    ...(exposes?.chats.map((c) => c.name) ?? []),
    ...(exposes?.catalyst ? [t("versions.exposes_catalyst")] : []),
  ].join(", ");
  return (
    <div className="vexpose">
      {/* read out when it appears: who will see the text is the point of the question */}
      <p className="recsync__line" role="alert">
        <Icon name="warn" />
        <span>{t("versions.exposes", { crystal, names })}</span>
      </p>
      <div className="recsync__acts">
        <Button size="sm" variant="secondary" isPending={busy} onPress={onOk}>
          {t("versions.exposes_ok")}
        </Button>
        <Button size="sm" variant="ghost" onPress={onCancel}>
          {t("versions.cancel")}
        </Button>
      </div>
    </div>
  );
}
