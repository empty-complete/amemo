import { IconButton } from "../../ui/IconButton";
import type { IconName } from "../../ui/icons";
import { Says } from "./Bubble";

/** The talk itself cannot be shown: why, and the one deed that helps. */
export function Trouble({
  text,
  icon,
  label,
  press,
}: {
  text: string;
  icon: IconName;
  label: string;
  press: () => void;
}) {
  return (
    <p className="talk__wait">
      <Says
        bad
        alert
        act={<IconButton className="tic" icon={icon} label={label} placement="top" onPress={press} />}
      >
        {text}
      </Says>
    </p>
  );
}
