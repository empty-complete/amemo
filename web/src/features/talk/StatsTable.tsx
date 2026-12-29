// The numbers of the base in an answer: a plain table, and each number leads where one works with it.
import { Link, type LinkProps } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { settingsWindow } from "../settings/store";
import type { Turn } from "./rows";

type Stats = NonNullable<Turn["statistics"]>;
const PLACE: Record<"atoms" | "links" | "review_open", LinkProps> = {
  atoms: { to: "/records" },
  links: { to: "/", search: { view: "map" } },
  review_open: { to: "/news" },
};
const ROWS = ["atoms", "objects", "links", "review_open"] as const;

export function StatsTable({ stats }: { stats: Stats }) {
  const { t, i18n } = useTranslation();
  return (
    <div className="prose tbub__stats">
      <table>
        <tbody>
          {ROWS.filter((key) => typeof stats[key] === "number").map((key) => {
            const count = Number(stats[key]).toLocaleString(i18n.language);
            return (
              <tr key={key}>
                <th scope="row">{t(`talk.counts.${key}`)}</th>
                <td>
                  {key === "objects" ? (
                    <button type="button" onClick={() => settingsWindow.open("storage/service")}>
                      {count}
                    </button>
                  ) : (
                    <Link {...PLACE[key]}>{count}</Link>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
