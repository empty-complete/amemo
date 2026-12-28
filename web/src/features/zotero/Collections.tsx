// A lost choice remains removable. A group is never added to the selection by discovering it.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { ChipField } from "../../ui/ChipField";
import { Group, Row, Switch } from "../settings/Row";
import type { Choice, View } from "./view";
import "./i18n/load";

export function Collections({
  view,
  ready,
  busy,
  onPick,
  onNotes,
  children,
}: {
  view: View;
  ready: boolean;
  busy: boolean;
  onPick: (choice: Choice) => void;
  onNotes: (on: boolean) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: ["zotero-collections"],
    queryFn: async () => data(await api.GET("/zotero/collections")),
    retry: false,
    enabled: ready,
  });
  const { whole, picked, groups } = view;
  const shared = list.data?.groups;
  const chosen = groups.filter((g) => g.enabled).map((g) => g.library);
  const known = (list.data?.collections ?? []).map((c) => ({ id: c.key, text: c.name }));
  const collections = [
    ...known,
    ...picked
      .filter((id) => !known.some((c) => c.id === id))
      .map((id) => ({ id, text: list.data ? t("zotero.absent", { name: id }) : id })),
  ];
  const libraries = [
    ...(shared ?? []),
    ...chosen
      .filter((id) => !shared?.some((g) => g.library === id))
      .map((library) => ({
        library,
        name: shared ? t("zotero.absent", { name: library.replace("group:", "") }) : library,
      })),
  ];
  return (
    <>
      <Group>
        <Row
          label={t("zotero.what")}
          info={[t("zotero.readonly"), t("zotero.playlist")].join("\n")}
          value={whole && t("zotero.whole")}
          fault={list.error && errorText(list.error, t("region.offline"))}
        >
          <Button
            size="sm"
            variant="outline"
            isDisabled={busy}
            onPress={() => onPick({ whole: !whole, picked: [] })}
          >
            {whole ? t("zotero.part") : t("zotero.everything")}
          </Button>
        </Row>
        {!whole && (
          <Row label={t("zotero.collections")}>
            <ChipField
              label={t("zotero.collections")}
              value={picked}
              groups={[{ id: "collections", options: collections }]}
              allLabel={t("zotero.collections")}
              disabled={busy || !ready}
              onChange={(picked) => onPick({ whole: false, picked })}
            />
          </Row>
        )}
        <Row label={t("zotero.notes")}>
          <Switch label={t("zotero.notes")} checked={view.notes} disabled={busy} onChange={onNotes} />
        </Row>
        {children}
      </Group>
      {(libraries.length > 0 || shared === null) && (
        <Group title={t("zotero.groups")} info={t("zotero.shared")}>
          {shared === null && <Row label="Zotero" fault={t("zotero.silent")} />}
          {libraries.map(({ library, name }) => (
            <Row key={library} label={name} value={groups.find((g) => g.library === library)?.count}>
              <Switch
                label={name}
                checked={chosen.includes(library)}
                disabled={busy}
                onChange={(on) =>
                  onPick({ groups: on ? [...chosen, library] : chosen.filter((key) => key !== library) })
                }
              />
            </Row>
          ))}
        </Group>
      )}
    </>
  );
}
