import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { readError } from "../../api/errors";
import { q } from "../../api/queries";
import { Fold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { CrystalPill } from "../crystals/CrystalSelect";
import { useCrystal } from "../crystals/choice";
import { settingsWindow } from "../settings/store";
import { Facts, VaultDetails } from "./VaultDetails";
import "./base.css";

const categories = ["atoms", "objects", "links"] as const;

export default function ServiceDetails() {
  const { t, i18n } = useTranslation();
  const { id: initial, crystals } = useCrystal();
  const [picked, setPicked] = useState<string | null | undefined>();
  const id = picked === undefined ? initial : picked;
  const crystal = crystals.find((c) => c.id === id) ?? null;
  const base = useQuery(q.base(id));
  const all = !id && crystals.length > 1;
  const counts: Record<string, unknown> | undefined = base.data?.counts;
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="vault-overview">
      <div>
        <CrystalPill
          label={t("crystals.switcher")}
          all={t("crystals.all")}
          crystals={crystals}
          crystal={crystal}
          onSelect={setPicked}
        />
        {crystal?.remote && (
          <Link
            to="/crystal/$id"
            params={{ id: crystal.id }}
            className="crysel__about"
            aria-label={t("crystals.about_page")}
            data-tip={t("crystals.about_page")}
            onClick={() => settingsWindow.close()}
          >
            <Icon name="info" />
          </Link>
        )}
      </div>
      {!all && (
        <p className="vault-scope">
          <span>{t("basepage.scope")}</span>
          {base.data?.name && <bdi>{base.data.name}</bdi>}
        </p>
      )}
      {base.isError && (
        <RegionState state="error" message={readError(base.error)} retry={() => base.refetch()} />
      )}
      {base.isPending && <RegionState state="loading" />}
      {base.data && (
        <dl className="vault-composition">
          {categories.map((category) => {
            const count = counts?.[category];
            const known = typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
            return (
              <div key={category}>
                <dt>{t(`basepage.${category}`)}</dt>
                <dd className={known ? undefined : "unavailable"}>
                  {known ? count.toLocaleString(i18n.language) : t("basepage.unavailable")}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {base.data && <Facts base={base.data} />}
      <Fold
        className="vault-details"
        open={expanded}
        onOpenChange={setExpanded}
        summary={t("basepage.backups")}
      >
        {expanded && <VaultDetails />}
      </Fold>
    </div>
  );
}
