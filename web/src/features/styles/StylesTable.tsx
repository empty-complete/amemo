// The table of «Стили» (literature 8.7): name, date and «Убрать». The last style has no «Убрать». The full name is
// shown on hover; a shipped GOST style stands without its purpose.
import { useTranslation } from "react-i18next";
import type { ReferenceStyle } from "../../api/references";
import { IconButton } from "../../ui/IconButton";

export function dateOf(iso: string | null | undefined, lang: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-GB", {
    timeZone: "UTC",
  });
}

export function StylesTable({
  styles,
  busy,
  onRemove,
}: {
  styles: ReferenceStyle[];
  busy: boolean;
  onRemove: (style: ReferenceStyle) => void;
}) {
  const { t, i18n } = useTranslation();
  const name = (s: ReferenceStyle) => (i18n.language === "en" ? s.name_en : s.name);
  return (
    <table className="styles-table">
      <thead>
        <tr>
          <th scope="col">{t("styles.name")}</th>
          <th scope="col">{t("styles.date")}</th>
          <th scope="col">
            <span className="sr-only">{t("styles.do.remove")}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {styles.map((s) => (
          <tr key={`${s.origin}:${s.id}`}>
            <td title={name(s)} className="styles-table__name">
              {name(s)}
            </td>
            <td className="styles-table__date">{dateOf(s.updated, i18n.language)}</td>
            <td className="styles-table__act">
              {styles.length > 1 && (
                <IconButton
                  icon="trash"
                  label={`${t("styles.do.remove")}: ${name(s)}`}
                  isDisabled={busy}
                  onPress={() => onRemove(s)}
                />
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
