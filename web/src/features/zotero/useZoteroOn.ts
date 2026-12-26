// Whether the switch «Zotero» of the settings is on (spec 9.6: «Отправить в Zotero» on the card and the bar of chosen
// rows shows only then). GET /zotero without check: the service answers from its own settings and asks Zotero nothing.
import { useQuery } from "@tanstack/react-query";
import { api, data } from "../../api/client";

export function useZoteroOn(): boolean {
  const view = useQuery({
    // under ["zotero"]: turning the switch in the settings asks this again
    queryKey: ["zotero", "on"],
    queryFn: async () => data(await api.GET("/zotero")),
    staleTime: 60_000,
    retry: false,
  });
  return !!view.data?.enabled;
}
