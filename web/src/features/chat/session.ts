import { useQuery } from "@tanstack/react-query";
import { api, data } from "../../api/client";

/** Whether the desktop app's session runs the Catalyst's jobs now. Without it (a browser on `amemo serve`, the app
 *  closed) a started job stays queued until the app opens; the start forms say so before a start. undefined while
 *  unknown, so nothing is said by mistake. */
export function useCatalystSession(): boolean | undefined {
  const query = useQuery({
    queryKey: ["catalyst-session"],
    queryFn: async () => data(await api.GET("/catalyst/jobs")).session,
    refetchInterval: 15_000,
    retry: false,
  });
  return query.data;
}
