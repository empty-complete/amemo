import type { QueryKey } from "@tanstack/react-query";

/** Whether an answer is read again when the window or the network comes back. The team of a cloud crystal is not: a
 * crystal kept in brief is asked by a press only (docs/team-server.md), and its section stays open in the settings. */
export const byItself = ({ queryKey }: { queryKey: QueryKey }) =>
  queryKey[0] !== "team" || queryKey[1] === "server";

const HERE = ["127.0.0.1", "localhost", "[::1]"];
/** A service on this computer answers without a network too, so the browser holds nothing back from it; a page of a
 * server waits until the network is there again. */
export const networkModeAt = (host: string) => (HERE.includes(host) ? "always" : "online");
