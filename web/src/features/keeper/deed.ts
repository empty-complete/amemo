// One press on a page of «Каталист»: what did not happen is said at the row it was pressed in, until the next press.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { bare } from "./words";

export function useDeed() {
  const { t } = useTranslation();
  const [fault, setFault] = useState<{ at: string; words: string }>();
  return {
    /** The words for the row named at; nothing — it went well. */
    faultOf: (at: string) => (fault?.at === at ? fault.words : undefined),
    /** Does it; true — it is done. */
    run: async (at: string, what: () => Promise<unknown>) => {
      setFault(undefined);
      try {
        await what();
        return true;
      } catch (e) {
        setFault({ at, words: bare(errorText(e, t("region.offline"))) });
        return false;
      }
    },
  };
}
