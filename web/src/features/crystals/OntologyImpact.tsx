import { useTranslation } from "react-i18next";
import type { Preview } from "../../api/queries/ontology";

type Concept = {
  scheme: string;
  code: string;
  label?: Record<string, string>;
  family?: string;
};
type Rule = {
  code: string;
  applies_to?: string;
  links?: { allowed?: string[]; required?: { rel: string; to_kinds?: string[] }[] };
};
type Definitions = { concepts?: Concept[]; templates?: Rule[] };

/** Definitions of the candidate schema as rows: kind, link, property, then the link rules of each kind. */
function DefinitionRows({ definitions }: { definitions: Definitions }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("ru") ? "ru" : "en";
  const concepts = definitions.concepts ?? [];
  const rules = definitions.templates ?? [];
  if (!concepts.length && !rules.length) return null;
  const name = (scheme: string) =>
    ["kind", "rel", "property"].includes(scheme) ? t(`ontology.${scheme}`) : scheme;
  return (
    <details>
      <summary>
        {t("ontology.definitions")} · {concepts.length + rules.length}
      </summary>
      <ul>
        {concepts.map((c) => (
          <li key={`${c.scheme}.${c.code}`}>
            <span>
              {name(c.scheme)} <code>{c.code}</code>
              {(c.label?.[lang] ?? c.label?.en) && ` · ${c.label?.[lang] ?? c.label?.en}`}
              {c.family && ` · ${c.family}`}
            </span>
          </li>
        ))}
        {rules.map((r) => (
          <li key={`rule.${r.code}`}>
            <span>
              {t("ontology.rule")} <code>{r.applies_to ?? r.code}</code>
              {r.links?.allowed?.length ? ` · ${t("ontology.allowed")}: ${r.links.allowed.join(", ")}` : ""}
              {r.links?.required?.length
                ? ` · ${t("ontology.required")}: ${r.links.required
                    .map((q) => (q.to_kinds?.length ? `${q.rel} → ${q.to_kinds.join(", ")}` : q.rel))
                    .join("; ")}`
                : ""}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function OntologyImpact({ preview }: { preview: Preview }) {
  const { t } = useTranslation();
  const commit = (preview.source as { commit?: unknown }).commit;
  return (
    <section aria-live="polite">
      <p>{t("ontology.impact", { records: preview.records, links: preview.links, move: preview.move })}</p>
      <p>
        <code>{preview.digest}</code>
      </p>
      {typeof commit === "string" && (
        <p>
          {t("ontology.commit")} <code>{commit}</code>
        </p>
      )}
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
      <DefinitionRows definitions={preview.definitions as Definitions} />
    </section>
  );
}
