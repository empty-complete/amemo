// The pages that a link opens without the shell of the app (/join, /about) stand in the box of the sign-in: a title, a
// line, one button lower right. Here is what they say when the link opens nothing, and what they show meanwhile.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { RegionState } from "../../ui/RegionState";

/** Своя служба amemo на этом компьютере: «Открыть в amemo» ведёт туда с ссылкой во фрагменте (#open=). */
export const OWN_SERVICE = "http://127.0.0.1:8767";

export type LinkTrouble = "invalid" | "no_code" | "too_many" | "tomorrow" | "failed";

/** Why the link opens nothing. A dead link: what to do, and amemo itself; where a repeat can help — «Повторить». */
export function LinkRefused({ why, retry }: { why: LinkTrouble; retry: () => void }) {
  const { t } = useTranslation();
  const dead = why === "invalid" || why === "no_code";
  // who already signed in here goes on here; anyone else has amemo on this computer
  const here = !!auth.token();
  return (
    <main className="signin">
      <div className="signin__box" role="alert">
        <h1 className="title">{t(`join.${why}`)}</h1>
        {dead && <p className="muted">{t(`join.${why}_text`)}</p>}
        <div className="signin__foot">
          {dead ? (
            <a
              className="pillbtn"
              href={here ? "/ui/" : `${OWN_SERVICE}/ui/`}
              target={here ? undefined : "_blank"}
              rel="noreferrer"
            >
              {t("join.open_own")}
            </a>
          ) : (
            <Button size="sm" onPress={retry}>
              {t("region.retry")}
            </Button>
          )}
        </div>
      </div>
    </main>
  );
}

/** Before the answer: nothing for the first moment (shell.css), then a grey box, so a fast answer does not blink. */
export function LinkWait() {
  return (
    <main className="signin">
      <div className="signin__box signin__box--wait">
        <RegionState state="loading" skeleton={<div className="skeleton-row" />} />
      </div>
    </main>
  );
}
