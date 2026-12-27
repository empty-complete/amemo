// The files of a publishing (lit-31, literature 10.7): each file the records and their cards cite, a row with its own
// tick «Отправить». A document goes only with its tick, which is off; the record goes without the file all the same.
// Shown only when the server takes a file without its bytes (an older server gets every file, as before).
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { Group, Row } from "../settings/Row";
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
  const send = t("team.docs_cloud.do.send");
  return (
    <div data-testid="publish-files">
      <Group title={t("team.docs_cloud.files")}>
        {[...files.values()].map((f) => {
          const name = f.name || f.object;
          return (
            <Row key={f.object} label={name}>
              <Check
                label={`${send} ${name}`}
                checked={f.send !== false}
                disabled={busy}
                onChange={(on) => onChange(f.digests ?? [], on)}
              >
                {send}
              </Check>
            </Row>
          );
        })}
      </Group>
    </div>
  );
}
