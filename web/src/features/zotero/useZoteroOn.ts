// Whether the switch «Zotero» of the settings is on (spec 9.6: «Отправить в Zotero» on the card and the bar of chosen
// rows shows only then). GET /zotero without check: the service answers from its own settings and asks Zotero nothing.
import { useQuery } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import { SETTINGS } from "./view";

export function useZoteroOn(asked = true): boolean {
  const view = useQuery({
    // the copy of the section: turning the switch in the settings shows here at once
    queryKey: SETTINGS,
    enabled: asked,
    queryFn: async () => data(await api.GET("/zotero")),
    staleTime: 60_000,
    retry: false,
  });
  return asked && !!view.data?.enabled;
}
