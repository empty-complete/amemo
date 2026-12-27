import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "../../api/client";
import { q } from "../../api/queries";
import { stillHere } from "../write/quickDrafts";

let asked = false;

/** Once for a page, when it loads: the thoughts saved on the device since the service started (its start screen, a lost
 * answer) go to the base. What this browser still holds stays with its field: the person sees it there and sends it.
 * Only the person of their own app keeps drafts on the device. A failure waits for the next page. */
export function DeliverDrafts() {
  const session = useQuery(q.session());
  const qc = useQueryClient();
  const own = !!(session.data?.local && session.data.agent.startsWith("person:") && !session.data.role);
  useEffect(() => {
    if (!own || asked) return;
    asked = true;
    api
      .POST("/drafts/deliver", { body: { skip: stillHere() } })
      .then(({ data }) => {
        if (!data) return;
        const refused = Object.keys(data.failed).length > 0 || Object.values(data.held).includes("conflict");
        if (data.delivered.length || refused) void qc.invalidateQueries();
      })
      .catch(() => {});
  }, [own, qc]);
  return null;
}
