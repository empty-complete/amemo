// The service of amemo does not answer. Every answer the program gets, whoever asked, says whether there is somebody
// at the other end. A question that waits says nothing: without a network the browser holds it back, and the service
// of this computer answers all the same. Then, and only then, one request goes past the queries and decides.
import { type QueryCache, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { ApiError } from "../../api/errors";

const nobody = (error: unknown) => error instanceof ApiError && error.status === 0;

/** By the last answer that came before anybody watched. */
function lostNow(cache: QueryCache): boolean {
  let last = 0;
  let lost = false;
  for (const { state } of cache.getAll()) {
    if (state.dataUpdatedAt > last) {
      last = state.dataUpdatedAt;
      lost = false;
    }
    if (state.errorUpdatedAt > last) {
      last = state.errorUpdatedAt;
      lost = nobody(state.error);
    }
  }
  return lost;
}

/** lost — nobody answers; again — asks once more, also for what the screen could not read. */
export function useLost(): { lost: boolean; again: () => void } {
  const client = useQueryClient();
  const [lost, setLost] = useState(() => lostNow(client.getQueryCache()));
  const asking = useRef(false);
  const ask = useCallback(() => {
    if (asking.current) return;
    asking.current = true;
    void api
      .GET("/session")
      .then(() => false, nobody)
      .then((silent) => {
        asking.current = false;
        setLost(silent);
      });
  }, []);
  useEffect(() => {
    const cache = client.getQueryCache();
    const stop = cache.subscribe((event) => {
      if (event.type !== "updated") return;
      const { action } = event;
      if (action.type === "pause") ask();
      else if (action.type === "error") setLost(nobody(action.error));
      // what the program itself put there (a change shown before it is saved) is no answer
      else if (action.type === "success" && !action.manual) setLost(false);
    });
    // the questions of the page that opens here were held back before anybody watched
    if (cache.findAll({ fetchStatus: "paused" }).length) ask();
    return stop;
  }, [client, ask]);
  const again = useCallback(() => {
    ask();
    const cache = client.getQueryCache();
    const unread = cache.findAll({ type: "active", predicate: ({ state }) => state.status === "error" });
    // held back by the browser they would stand grey until the network comes, so they go past it too
    for (const query of unread)
      query.fetch({ ...query.options, networkMode: "always" }, { cancelRefetch: true }).catch(() => {});
  }, [client, ask]);
  return { lost, again };
}
