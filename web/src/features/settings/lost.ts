// The service of amemo does not answer. No request of its own: every answer the program gets, whoever asked, says
// whether there is somebody at the other end.
import { type QueryCache, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../../api/errors";

const nobody = (error: unknown) => error instanceof ApiError && error.status === 0;

/** By the last answer that came before anybody watched. */
function lostNow(cache: QueryCache): boolean {
  let last = 0;
  let lost = false;
  for (const { state } of cache.getAll()) {
    if (state.fetchStatus === "paused") return true;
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

/** lost — nobody answers; again — asks once more for what the screen could not read. */
export function useLost(): { lost: boolean; again: () => void } {
  const client = useQueryClient();
  const [lost, setLost] = useState(() => lostNow(client.getQueryCache()));
  useEffect(
    () =>
      client.getQueryCache().subscribe((event) => {
        if (event.type !== "updated") return;
        const { action } = event;
        if (action.type === "pause") setLost(true);
        else if (action.type === "error") setLost(nobody(action.error));
        // what the program itself put there (a change shown before it is saved) is no answer
        else if (action.type === "success" && !action.manual) setLost(false);
      }),
    [client],
  );
  const again = useCallback(
    () =>
      void client.refetchQueries({
        type: "active",
        predicate: ({ queryKey, state }) => state.status === "error" || queryKey[0] === "session",
      }),
    [client],
  );
  return { lost, again };
}
