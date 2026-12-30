// The windows of «⋯» of a document: its bibliography from a registry (lit-28) or from Catalyst (lit-20), and the card
// into Zotero (lit-37). Each names what leaves the computer before it does.
import { useQueryClient } from "@tanstack/react-query";
import { SendDialog } from "../../zotero/SendDialog";
import { Fill } from "../Fill";
import { Lookup } from "../Lookup";
import { cardId, cardKey } from "./query";

export default function CardDeed({
  deed,
  recordRef,
  onClose,
}: {
  deed: "look" | "fill" | "zotero";
  recordRef: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const id = cardId(recordRef);
  if (deed === "look") return <Lookup cards={[id]} onClose={onClose} />;
  if (deed === "fill") return <Fill cards={[id]} onClose={onClose} />;
  return (
    <SendDialog
      records={[id]}
      onClose={(sent) => {
        onClose();
        if (sent) void client.invalidateQueries({ queryKey: cardKey(id) });
      }}
    />
  );
}
