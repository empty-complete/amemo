// The one row of «Новое» that the update brings: agents now only read cloud crystals. Told once, until an answer.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { useNoticeAnswer, useRightsNotice } from "./rights";
import "../team-work/parts.css";
import "./i18n/load";
import "./rights.css";

export function RightsNotice() {
  const { t } = useTranslation();
  const due = useRightsNotice();
  const answer = useNoticeAnswer();
  if (due)
    return (
      <div className="tw-band rights-notice">
        <Icon name="info" />
        <span>
          {t("rights.notice")}
          {answer.error && (
            <span className="tw-band__sub" role="alert">
              {errorText(answer.error, t("region.offline"))}
            </span>
          )}
        </span>
        <Button size="sm" variant="ghost" isDisabled={answer.isPending} onPress={() => answer.mutate("undo")}>
          {t("rights.undo")}
        </Button>
        <Button size="sm" isDisabled={answer.isPending} onPress={() => answer.mutate("ok")}>
          {t("rights.ok")}
        </Button>
      </div>
    );
  // the answer took the row away; «Вернуть» is confirmed in its place
  return answer.data && answer.variables === "undo" ? (
    <p className="tw-band" role="status">
      <Icon name="check" />
      <span>{t("rights.undone")}</span>
    </p>
  ) : null;
}
