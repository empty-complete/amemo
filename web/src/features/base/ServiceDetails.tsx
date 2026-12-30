import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { readError } from "../../api/errors";
import { q } from "../../api/queries";
import { Fold } from "../../ui/Fold";
import { RegionState } from "../../ui/RegionState";
import { Facts, VaultDetails } from "./VaultDetails";
import "./base.css";

export default function ServiceDetails() {
  const { t } = useTranslation();
  const base = useQuery(q.base());
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="vault-overview">
      {base.isError && (
        <RegionState state="error" message={readError(base.error)} retry={() => base.refetch()} />
      )}
      {base.isPending && <RegionState state="loading" />}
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
