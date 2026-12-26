import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { RegionState } from "../../ui/RegionState";
import { CrystalSelect } from "../crystals/CrystalSelect";
import { useCrystal } from "../crystals/choice";
import { VaultDetails } from "./VaultDetails";
import "./base.css";
import { Fold } from "../../ui/Fold";

const categories = ["atoms", "objects", "links"] as const;

export function BasePage() {
  const { t } = useTranslation();
  return (
    <section className="basepage" aria-labelledby="base-title">
      <div className="page-head">
        <h1 id="base-title">{t("nav.base")}</h1>
        <CrystalSelect />
      </div>
      <VaultOverview />
    </section>
  );
}

/** Состав кристалла, выбранного переключателем (как на других страницах), и служебные сведения: страница /base
 * («О кристалле»). «Все кристаллы» — сумма по всем, и страница так и говорит. */
export function VaultOverview() {
  const { t, i18n } = useTranslation();
  const { id, crystals } = useCrystal();
  const base = useQuery(q.base(id));
  const all = !id && crystals.length > 1;
  const counts: Record<string, unknown> | undefined = base.data?.counts;
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="vault-overview">
      <p className="vault-scope">
        {all ? (
          <span>{t("crystals.all")}</span>
        ) : (
          <>
            <span>{t("basepage.scope")}</span>
            {base.data?.name && <bdi>{base.data.name}</bdi>}
          </>
        )}
      </p>
      {base.isError && (
        <RegionState
          state="error"
          message={errorText(base.error, t("region.offline"))}
          retry={() => base.refetch()}
        />
      )}
      {base.isPending && <RegionState state="loading" />}
      {base.data && (
        <dl className="vault-composition">
          {categories.map((category) => {
            const count = counts?.[category];
            const known = typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
            return (
              <div key={category}>
                <dt>
                  {t(`basepage.${category}`)}
                  <span>{t(`basepage.${category}_hint`)}</span>
                </dt>
                <dd className={known ? undefined : "unavailable"}>
                  {known ? count.toLocaleString(i18n.language) : t("basepage.unavailable")}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      <Fold
        className="vault-details"
        open={expanded}
        onOpenChange={setExpanded}
        summary={t("basepage.details")}
      >
        {expanded && <VaultDetails base={base.data} />}
      </Fold>
    </div>
  );
}
