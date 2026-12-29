// A window with something typed, chosen or shown once is never lost by one press: its foot itself asks.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import "./i18n/load";

/** lose — something goes with the window; leave — it closes. ×, Esc, a press beside and [Отмена] all come to `close`:
 * the first one asks, the next one is [Назад]. Only [Закрыть] of the question leaves. */
export function useLoss(lose: boolean, leave: () => void) {
  const [asked, ask] = useState(false);
  const asking = asked && lose;
  return {
    asking,
    back: () => ask(false),
    close: () => {
      if (asking) ask(false);
      else if (lose) ask(true);
      else leave();
    },
  };
}

/** What goes with the window, and the two ways: the safe one takes the focus. */
export function Guard({ text, back, onClose }: { text: string; back: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <p role="alert">{text}</p>
      <Button autoFocus variant="outline" onPress={back}>
        {t("apps.own.back")}
      </Button>
      <Button variant="outline" onPress={onClose}>
        {t("apps.key.close")}
      </Button>
    </>
  );
}
