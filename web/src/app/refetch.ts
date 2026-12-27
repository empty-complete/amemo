import type { QueryKey } from "@tanstack/react-query";

/** Whether an answer is read again when the window or the network comes back. The team of a cloud crystal is not: a
 * crystal kept in brief is asked by a press only (docs/team-server.md), and its section stays open in the settings. */
export const byItself = ({ queryKey }: { queryKey: QueryKey }) =>
  queryKey[0] !== "team" || queryKey[1] === "server";
