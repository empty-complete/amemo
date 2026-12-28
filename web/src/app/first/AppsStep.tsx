// The second step, «Где пользоваться amemo»: the list of «Приложения» itself, so what is learnt here is there again in
// the settings. Everything in it can wait: «Позже» closes it, and it does not come again.
import { Button } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { AppsList } from "../../features/connections/AppsList";
import { placesOf, useConnectionCalls, useConnections } from "../../features/connections/connections";
import { Window, WindowFoot } from "../../ui/Window";
import "./first.css";

export function AppsStep({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const calls = useConnectionCalls();
  const some = placesOf(useConnections().data).some((p) => p.state === "connected" || p.state === "waiting");
  const leave = () => {
    // the mark is for the next start only: a service that does not answer stops nobody
    void calls.seen(some ? "accepted" : "skipped").catch(() => undefined);
    onDone();
  };
  return (
    <Window
      className="modal appwin"
      title={t("apps.first.title")}
      isDismissable={false}
      onOpenChange={(open) => !open && leave()}
    >
      <div className="first__apps">
        <AppsList />
      </div>
      <WindowFoot>
        <Button variant="outline" onPress={leave}>
          {t(some ? "apps.do.done" : "apps.first.later")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
