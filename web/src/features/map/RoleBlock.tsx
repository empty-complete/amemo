import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { Unfold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { type AuthorScope, roleOf } from "./roles";

/** Role of the selected thought in the verified semantic graph of the current author scope (graph-roles/1). */
export function RoleBlock({ atom, scope }: { atom: string; scope: AuthorScope }) {
  const { t } = useTranslation();
  const roles = useQuery(q.graphRoles(scope));
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const scopeName = t(`roles.scope_${scope}`);
  const role = roleOf(roles.data, atom);
  // the card of a document has no role, and nothing is outside of all authors
  if (roles.isSuccess && !role && scope === "all") return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group of facts inside the card, not form fields
    <section role="group" aria-label={t("roles.title")} className="mapcard__role">
      <p className="mapcard__meta muted">{t("roles.title")}</p>
      {roles.isPending ? (
        <p className="mapcard__meta muted waits">{t("region.loading")}</p>
      ) : roles.isError ? (
        <p className="mapcard__meta">{errorText(roles.error, t("region.offline"))}</p>
      ) : !role ? (
        <p className="mapcard__meta">{t("roles.outside", { scope: scopeName })}</p>
      ) : (
        <>
          <p className="mapcard__stage">
            <strong
              data-stage={role.stage}
              data-tip={role.stage === "seed" ? t("roles.stage_seed_hint") : undefined}
            >
              {t(`roles.stage_${role.stage}`)}
            </strong>
            {" · "}
            {role.neighbours ? t("roles.neighbours", { count: role.neighbours }) : t("roles.no_neighbours")}
          </p>
          {role.unreviewed > 0 && (
            <p className="mapcard__meta muted">{t("roles.unreviewed", { count: role.unreviewed })}</p>
          )}
          {role.group && <p className="mapcard__meta">{t("roles.group", { count: role.group.size })}</p>}
          {role.core && <p className="mapcard__meta">{t("roles.core", { count: role.core.size })}</p>}
          {role.bridge && (
            <>
              <p className="mapcard__meta">{t("roles.bridge", { count: role.bridge.cyclicGroups })}</p>
              <button
                type="button"
                className="mapcard__toggle"
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => setOpen(!open)}
              >
                {t("roles.show_paths")}
                <Icon name="down" size={14} />
              </button>
              <Unfold open={open} id={panelId}>
                <BridgeDetail atom={atom} scope={scope} snapshot={roles.data.snapshot} />
              </Unfold>
            </>
          )}
          <p className="mapcard__meta muted">{t("roles.note", { scope: scopeName })}</p>
        </>
      )}
    </section>
  );
}

function BridgeDetail({ atom, scope, snapshot }: { atom: string; scope: AuthorScope; snapshot: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const detail = useQuery(q.graphBridge({ ref: atom, snapshot, scope }));
  const stale = detail.error instanceof ApiError && detail.error.code === "snapshot_stale";
  // the graph changed after the summary: read the summary again, the card follows the new snapshot
  useEffect(() => {
    if (stale) client.invalidateQueries({ queryKey: ["graph-roles", scope] });
  }, [stale, client, scope]);
  if (detail.isPending) return <p className="mapcard__meta muted waits">{t("region.loading")}</p>;
  if (detail.isError)
    return (
      <p className="mapcard__meta">
        {stale ? t("roles.stale") : errorText(detail.error, t("region.offline"))}
      </p>
    );
  const label = (ref?: string) => (ref ? (detail.data.labels[ref] ?? ref) : "");
  return (
    <ul className="mapcard__paths">
      {detail.data.groups.map((group) => (
        <li key={group.atoms[0]} className="mapcard__path">
          <span className="mapcard__meta muted">{t("roles.group_size", { count: group.atoms.length })}</span>
          <span>{t("roles.path", { steps: group.path.map(label).join(" → ") })}</span>
          <span className="mapcard__meta">
            {t("roles.cycle", { steps: [...group.cycle, group.cycle[0]].map(label).join(" → ") })}
          </span>
        </li>
      ))}
    </ul>
  );
}
