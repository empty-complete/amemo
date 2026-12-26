// The files of a publishing (lit-31, literature 10.7): each file the records and their cards cite, with its own tick
// «Отправить файл». A document goes only with its tick, which is off; the record goes without the file all the same.
// Shown only when the server takes a file without its bytes (an older server gets every file, as before).
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import "./i18n/load";

type Out = components["schemas"]["OutgoingRecord"];
type File = Out["files"][number];

export function PublishFiles({
  items,
  shown,
  busy,
  onChange,
}: {
  items: Out[];
  shown: boolean;
  busy?: boolean;
  onChange: (digests: string[], on: boolean) => void;
}) {
  const { t } = useTranslation();
  if (!shown) return null;
  const files = new Map<string, File>();
  for (const item of items)
    for (const f of item.files) if ((f.digests ?? []).length && !files.has(f.object)) files.set(f.object, f);
  if (!files.size) return null;
  return (
    <div className="teamdlg__docs" data-testid="publish-files">
      <p>{t("team.docs_cloud.files")}</p>
      <ul className="teamout">
        {[...files.values()].map((f) => (
          <li key={f.object} className="teamout__item">
            <Check
              checked={f.send !== false}
              disabled={busy}
              onChange={(on) => onChange(f.digests ?? [], on)}
            >
              {t("team.docs_cloud.do.send_file")}
            </Check>
            <span className="teamout__name">{f.name || f.object}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
