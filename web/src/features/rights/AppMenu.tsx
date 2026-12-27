// «…» of an app that is let in: «Кристаллы» — the window with its rights — and the way to close it.
import { Button, Dropdown, Label } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { Window, WindowFoot } from "../../ui/Window";
import { RightsList } from "./RightsList";
import { isProgram, useNoticeSeen } from "./rights";
import "./i18n/load";
import "./rights.css";

export function AppMenu({
  name,
  who,
  leave,
  isDisabled,
}: {
  /** The app as its row calls it. */
  name: string;
  /** Its name in GET /rights; without it the menu has no «Кристаллы»: the app is not connected. */
  who?: string;
  /** «Отключить», «Отозвать». */
  leave?: { label: string; run: () => void };
  isDisabled?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Dropdown>
        <Tip text={t("record.more")}>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            isDisabled={isDisabled}
            aria-label={`${t("record.more")}: ${name}`}
          >
            <Icon name="more" />
          </Button>
        </Tip>
        <Dropdown.Popover>
          <Dropdown.Menu onAction={(key) => (key === "crystals" ? setOpen(true) : leave?.run())}>
            {who && (
              <Dropdown.Item id="crystals" textValue={t("settings.s_storage")}>
                <Label>{t("settings.s_storage")}</Label>
              </Dropdown.Item>
            )}
            {leave && (
              <Dropdown.Item id="leave" textValue={leave.label}>
                <Label>{leave.label}</Label>
              </Dropdown.Item>
            )}
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
      <Leaving>
        {open && who && <RightsWindow who={who} name={name} onClose={() => setOpen(false)} />}
      </Leaving>
    </>
  );
}

/** «Кристаллы · Codex»: every choice is saved at once, the button only closes. */
export function RightsWindow({ who, name, onClose }: { who: string; name: string; onClose: () => void }) {
  const { t } = useTranslation();
  useNoticeSeen(isProgram(who));
  return (
    <Window title={t("rights.title", { name })} onOpenChange={(open) => !open && onClose()}>
      <div className="rights-window">
        <RightsList who={who} />
      </div>
      <WindowFoot>
        <Button onPress={onClose}>{t("rights.done")}</Button>
      </WindowFoot>
    </Window>
  );
}
