// «⋯»: what else can be done here, each deed by its name. Beside the one button of a bar or a window.
import { useTranslation } from "react-i18next";
import type { Deed } from "./ChoiceBar";
import { StepMenu } from "./StepMenu";

export function More({
  deeds,
  label,
  disabled,
}: {
  deeds: readonly Deed[];
  label?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <StepMenu
      label={label ?? t("record.more")}
      disabled={disabled || deeds.every((d) => d.disabled)}
      rows={() => deeds}
    />
  );
}
