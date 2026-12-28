// «Не сохранилось (!)»: what happened in two words, and why under the mark beside them. A reader hears both.
import { useTranslation } from "react-i18next";
import { InfoTip } from "./InfoTip";

export function Reason({
  words,
  className,
  inside,
}: {
  /** The whole sentence: the reason stands after its first colon. */
  words: string;
  className?: string;
  /** The words stand in a row that is pressed whole (InfoTip). */
  inside?: boolean;
}) {
  const { i18n } = useTranslation();
  const [state, ...rest] = words.split(": ");
  const reason = rest.join(": ");
  return (
    <>
      <span className={className}>{state}</span>
      {reason && (
        <>
          <span className="sr-only">: {reason}</span>
          <InfoTip inside={inside} tone="warning">
            {reason.charAt(0).toLocaleUpperCase(i18n.language) + reason.slice(1)}
          </InfoTip>
        </>
      )}
    </>
  );
}
