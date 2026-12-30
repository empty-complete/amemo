import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { Fault } from "../settings/Row";

export function ReadFault({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useTranslation();
  const offline = error instanceof ApiError && error.status === 0;
  return (
    <div className="docs-task">
      {offline ? (
        <span role="alert" className="muted">
          {t("docs.page.disconnected")}
        </span>
      ) : (
        <Fault role="alert">{t("docs.page.read_failed")}</Fault>
      )}
      <Button size="sm" variant="outline" onPress={retry}>
        {t("docs.page.retry")}
      </Button>
    </div>
  );
}
