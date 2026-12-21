import { useTranslation } from "react-i18next";
import type { Preview } from "../../api/queries/ontology";

export function OntologyImpact({ preview }: { preview: Preview }) {
  const { t } = useTranslation();
  return (
    <section aria-live="polite">
      <p>{t("ontology.impact", { records: preview.records, links: preview.links, move: preview.move })}</p>
      <p>
        <code>{preview.digest}</code>
      </p>
      {(["added", "removed", "changed"] as const).map(
        (k) =>
          preview.diff[k].length > 0 && (
            <p key={k}>
              {t(`ontology.${k}`)} · {preview.diff[k].join(", ")}
            </p>
          ),
      )}
      {preview.conflicts.length > 0 && (
        <p role="alert">
          {t("ontology.conflicts")} · {preview.conflicts.join(", ")}
        </p>
      )}
      {preview.transforms?.map((change) => (
        <p key={change.record}>
          <code>{change.record}</code> · {change.from} → {change.to}
        </p>
      ))}
      <details>
        <summary>{t("ontology.definitions")}</summary>
        <pre>{JSON.stringify(preview.definitions, null, 2)}</pre>
      </details>
    </section>
  );
}
