// «Искать в других» (net-9): under the own results, a button that sends the query to the crystals kept in brief.
// Nothing leaves before the press; the hint names who will see the query. A kept topic that matches a word of the
// query is named without any request.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../../api/errors";
import type { components } from "../../../api/schema";
import { InfoTip } from "../../../ui/InfoTip";
import { farApi } from "./api";
import "./i18n/load";
import "./far.css";

type Found = components["schemas"]["FarSearch"];

export function FarSearch({ q }: { q: string }) {
  const { t } = useTranslation();
  const names = useQuery({
    queryKey: ["far-names"],
    queryFn: farApi.names,
    staleTime: 60_000,
  });
  const [found, setFound] = useState<{ q: string; data: Found } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const crystals = names.data?.crystals ?? [];
  if (!crystals.length || !q.trim()) return null;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const topics = crystals.flatMap((c) =>
    c.topics.filter((topic) => words.includes(topic.toLowerCase())).map((topic) => ({ c, topic })),
  );
  const ask = async () => {
    setBusy(true);
    setFailure("");
    try {
      // only the crystals the hint names are asked (far-7)
      setFound({
        q,
        data: await farApi.search(
          q,
          crystals.map((c) => c.id),
        ),
      });
    } catch (e) {
      setFailure(errorText(e, t("far.no_link")));
    } finally {
      setBusy(false);
    }
  };
  const shown = found && found.q === q ? found.data : null;
  return (
    <div className="far__group far__search">
      {topics.map(({ c, topic }) => (
        <Link key={`${c.id}/${topic}`} to="/crystal/$id" params={{ id: c.id }}>
          {t("far.topic", { name: c.name, topic })}
        </Link>
      ))}
      {!shown && (
        <span className="far__actions">
          <Button size="sm" variant="secondary" isPending={busy} onPress={() => void ask()}>
            {t("far.search")}
          </Button>
          <InfoTip label={t("far.search")}>
            {t("far.goes_to", {
              names: crystals.map((c) => c.name).join(", "),
            })}
          </InfoTip>
        </span>
      )}
      {failure && <p role="alert">{failure}</p>}
      {shown?.groups.map((g) => (
        <section key={g.crystal.id} className="far__group" aria-label={g.crystal.name}>
          <h3>{t("far.group", { name: g.crystal.name, count: g.items.length })}</h3>
          {g.state === "no_connection" ? (
            <p className="far__strip">{t("far.no_link")}</p>
          ) : g.state === "closed" ? (
            <p className="far__strip">{t("far.closed")}</p>
          ) : g.items.length === 0 ? (
            <p className="far__strip">{t("far.not_found")}</p>
          ) : (
            <ul className="far__list">
              {g.items.map((item) => (
                <li key={item.wire}>
                  <Link to="/far/$crystal/$wire" params={{ crystal: g.crystal.id, wire: item.wire }}>
                    {item.label ?? item.wire}
                  </Link>
                  {item.snippet && <small className="far__strip"> · {item.snippet}</small>}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
