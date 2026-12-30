import { Button } from "@heroui/react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Cure } from "./Cure";
import { Wait } from "./motion/Wait";
import "./ui.css";

type Props =
  | { state: "loading"; skeleton?: ReactNode; children?: never }
  | { state: "empty"; text: string; action?: { label: string; onPress: () => void } }
  | { state: "error"; message: string; retry?: () => void; inline?: boolean };

/** Четыре состояния области данных: загрузка (скелет той формы, что придёт), пусто (строка и действие), ошибка (что сломалось и кнопка, которая помогает). Полное состояние рисует сам экран. */
export function RegionState(props: Props) {
  const { t } = useTranslation();
  if (props.state === "loading") {
    return (
      <Wait role="status" aria-live="polite" aria-label={t("region.loading")}>
        {props.skeleton ?? (
          <div style={{ display: "grid", gap: 8 }}>
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="skeleton-row" />
            ))}
          </div>
        )}
      </Wait>
    );
  }
  if (props.state === "empty") {
    return (
      <div className="region-msg">
        <p>{props.text}</p>
        {props.action && (
          <Button variant="secondary" size="sm" onPress={props.action.onPress}>
            {props.action.label}
          </Button>
        )}
      </div>
    );
  }
  // a fault inside the service has no words for a person: the screen says only that it could not read
  const inside = [t("error.code.internal"), t("error.status.500"), t("error.status.503")];
  const message = inside.includes(props.message) ? t("region.read") : props.message;
  const offline = props.message === t("region.offline") || props.message === t("statusbar.offline");
  return (
    <div
      className="region-msg"
      role="alert"
      data-offline={offline || undefined}
      data-inline={props.inline || undefined}
    >
      <p>{message}</p>
      <Cure text={message} retry={props.retry} variant="outline" />
    </div>
  );
}
