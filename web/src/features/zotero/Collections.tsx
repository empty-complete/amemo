// «Коллекции» of the Zotero section (literature design 9.2): the whole library or ticked collections. The list is
// asked from Zotero by the service only while the section is open and the switch is on.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { Check } from "../../ui/Check";
import { RegionState } from "../../ui/RegionState";
import { lineOfCode, ZoteroState } from "./ZoteroState";
import "./i18n/load";

export function Collections({
  whole,
  picked,
  onPick,
}: {
  whole: boolean;
  picked: string[];
  onPick: (choice: { whole: boolean; picked: string[] }) => void;
}) {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: ["zotero-collections"],
    queryFn: async () => data(await api.GET("/zotero/collections")),
    retry: false,
  });
  const toggle = (key: string, on: boolean) =>
    onPick({ whole: false, picked: on ? [...picked, key] : picked.filter((k) => k !== key) });
  const refused = list.error instanceof ApiError ? lineOfCode(list.error.code) : null;
  return (
    <fieldset className="zotero__collections">
      <legend>{t("zotero.collections")}</legend>
      <Check checked={whole} onChange={(on) => onPick({ whole: on, picked: [] })}>
        {t("zotero.whole")}
      </Check>
      {list.isPending && !whole && <RegionState state="loading" />}
      {refused && <ZoteroState line={refused} />}
      {!whole &&
        (list.data?.collections ?? []).map((c) => (
          <Check key={c.key} checked={picked.includes(c.key)} onChange={(on) => toggle(c.key, on)}>
            {c.name}
          </Check>
        ))}
    </fieldset>
  );
}
