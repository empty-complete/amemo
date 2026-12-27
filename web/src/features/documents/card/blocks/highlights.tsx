// «Выделения» on the card (lit-36 joined to lit-18; spec 9.5): the same block as on the page of a file, once on the
// page, for all the files the card holds (GET /documents/{id}/highlights takes the card), also before amemo read the
// file of Zotero: its highlights came with «Прочитать». Only the person of the app reads highlights, as on the page of
// a file.
import { useQuery } from "@tanstack/react-query";
import { q } from "../../../../api/queries";
import { Highlights } from "../../Highlights";
import type { CardInfo } from "../slots";

export const order = 10;

export default function CardHighlights({ card }: { card: CardInfo }) {
  const session = useQuery(q.session());
  const own = !!session.data?.owner && !session.data?.role;
  if (!own || card.cloud || (!card.files.length && !card.unread)) return null;
  return <Highlights id={card.id} />;
}
