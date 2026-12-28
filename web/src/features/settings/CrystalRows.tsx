// The same rows for personal and connected crystals.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { lazy } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { Crystal } from "../crystals/choice";
import { useCrystalRights } from "../rights/rights";
import { crystalPage, type PageProps } from "./places";
import { PageRow, Row } from "./Row";
import { settingsWindow } from "./store";
import "./i18n/load";

type Props = { crystal: Crystal } & Pick<PageProps, "go">;

export const KindsRow = lazy(() => import("../team-work/KindsDialog").then((m) => ({ default: m.KindsRow })));

export function RecordsRow({ crystal }: { crystal: Crystal }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  return (
    <Row label={t("storage.records")} value={crystal.atoms.toLocaleString(i18n.language)}>
      <Button
        size="sm"
        variant="outline"
        onPress={() => {
          settingsWindow.close();
          void navigate({ to: "/records", search: { crystal: crystal.id } as never });
        }}
      >
        {t("storage.open")}
      </Button>
    </Row>
  );
}

export function canBind(crystal: Crystal) {
  const r = crystal.remote;
  if (!r) return crystal.purpose !== "catalyst";
  return (r.role === "admin" || r.role === "member") && r.state !== "revoked" && r.state !== "detached";
}

export function FolderRow({ crystal, go }: Props) {
  const { t } = useTranslation();
  const projects = useQuery(q.projects());
  const folders = projects.data?.projects.filter((p) => p.crystal === crystal.id && p.state === "trusted");
  // Existing trust can still be withdrawn after losing write access.
  if (!canBind(crystal) && !folders?.length) return null;
  const page = `${crystalPage(crystal.id)}/folders`;
  return (
    <PageRow
      label={t("storage.folders")}
      info={t("storage.folder_tip")}
      value={folders?.length || undefined}
      to={`storage/${page}`}
      onOpen={() => go(page)}
    />
  );
}

export function AgentRow({ crystal, go }: Props) {
  const { t } = useTranslation();
  const { page } = useCrystalRights(crystal.id);
  // Count every row the person will see, including «Остальные», with the ceiling set by the server.
  const total = page?.agents.length;
  const n = page?.agents.filter((a) => a.effective !== "deny").length;
  const to = `${crystalPage(crystal.id)}/agents`;
  return (
    <PageRow
      label={t("storage.agents")}
      info={t("storage.agents_tip")}
      value={page && t(n === total ? "storage.all" : "storage.some", { n, total })}
      to={`storage/${to}`}
      onOpen={() => go(to)}
    />
  );
}
