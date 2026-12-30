// The one button of every panel at the right: «Свернуть панель» is the last of its first row, «Развернуть панель» stands
// in the same corner of the sheet while the panel is folded. It ends nothing and forgets nothing; whoever folds the
// panel gives the focus to what opens it again.
import { Button, type ButtonProps } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Tip } from "./IconButton";
import { Icon } from "./icons";
import "./i18n/load";
import "./ui.css";

type Press = Pick<ButtonProps, "onPress">;

/** name: which panel, for the reader alone: a frame has one at each side. keys: what folds it besides, in its hint. */
export function FoldPanel({
  panel,
  name,
  keys,
  onPress,
}: { panel: string; name: string; keys?: string } & Press) {
  const { t } = useTranslation();
  return (
    <Tip text={keys ? `${t("panel.fold")} ${keys}` : t("panel.fold")}>
      <Button
        className="iconbtn"
        aria-label={t("panel.fold_named", { name })}
        aria-expanded
        aria-controls={panel}
        onPress={onPress}
      >
        <Icon name="sidebarRight" />
      </Button>
    </Tip>
  );
}

export function OpenPanel({ name, onPress }: { name: string } & Press) {
  const { t } = useTranslation();
  return (
    <Tip text={t("panel.open")}>
      <Button
        className="iconbtn leaf__panel"
        aria-label={t("panel.open_named", { name })}
        aria-expanded={false}
        onPress={onPress}
      >
        <Icon name="sidebarRight" />
      </Button>
    </Tip>
  );
}
