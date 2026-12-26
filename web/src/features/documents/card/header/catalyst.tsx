// «Каталист» on the card (lit-20): the button opens the window that says the first pages go to the model; it is off
// on a card without a file of its own and on a card of a cloud crystal (a machine never writes there).
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../../ui/icons";
import { Fill } from "../../Fill";
import type { CardInfo } from "../slots";
import "../../i18n/load";

export const order = 11;

export default function CatalystButton({ card }: { card: CardInfo }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        isDisabled={card.cloud || !card.files.length}
        onPress={() => setOpen(true)}
      >
        <Icon name="agent" />
        {t("docs.fill.do.catalyst")}
      </Button>
      {open && <Fill cards={[card.id]} onClose={() => setOpen(false)} />}
    </>
  );
}
