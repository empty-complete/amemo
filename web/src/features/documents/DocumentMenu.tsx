import type { Deed } from "../../ui/ChoiceBar";
import { Icon } from "../../ui/icons";
import { More } from "../../ui/More";
import { StepMenu } from "../../ui/StepMenu";

export function DocumentMenu({ label, deeds, primary }: { label: string; deeds: Deed[]; primary?: boolean }) {
  if (!primary) return <More label={label} deeds={deeds} />;
  return (
    <StepMenu className="pillbtn" label={label} rows={() => deeds}>
      <span className="sr-only">{label}</span>
      <span className="docs-add__plus">
        <Icon name="plus" />
      </span>
      <span className="docs-menu__name" aria-hidden="true">
        {label}
        <Icon name="down" />
      </span>
    </StepMenu>
  );
}
