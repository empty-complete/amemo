import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { Preview } from "../../api/queries/ontology";
import { Fold } from "../../ui/Fold";
import { IconButton } from "../../ui/IconButton";
import { useCopy } from "../../ui/useCopy";

/** A fingerprint or a commit, shortened to 8 characters with a copy icon for the whole value. */
export function Fingerprint({ value }: { value: string }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("ontology.copy_failed"));
  return (
    <span className="ontology-print">
      <code title={value}>{value.slice(0, 8)}</code>
      <IconButton
        icon="copy"
        label={t("ontology.copy")}
        onPress={() => void copy(value, t("ontology.copied"))}
      />
      <span className="sr-only" aria-live="polite">
        {message}
      </span>
    </span>
  );
}

type Concept = {
  scheme: string;
  code: string;
  label?: Record<string, string>;
  family?: string;
};
type Need = { rel: string; to_kinds?: string[]; severity?: string };
type Field = { path: string; required?: boolean; min_count?: number; severity?: string };
type Rule = {
  code: string;
  applies_to?: string;
  fields?: Field[];
  links?: { allowed?: string[]; required?: Need[] };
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
    <Fold summary={`${t("ontology.definitions")} · ${concepts.length + rules.length}`} level={4}>
      <ul>
        {concepts.map((c) => (
          <li key={`${c.scheme}.${c.code}`}>
            <span>
              {name(c.scheme)} <code>{c.code}</code>
              {(c.label?.[lang] ?? c.label?.en) && ` · ${c.label?.[lang] ?? c.label?.en}`}
              {c.family && ` · ${t(`family.${c.family}`, { defaultValue: c.family })}`}
            </span>
          </li>
        ))}
        {rules.map((r) => {
          const need = (q: Need) => (q.to_kinds?.length ? `${q.rel} → ${q.to_kinds.join(", ")}` : q.rel);
          const hard = r.links?.required?.filter((q) => q.severity !== "warning") ?? [];
          const soft = r.links?.required?.filter((q) => q.severity === "warning") ?? [];
          const field = (f: Field) =>
            `${f.path}${f.min_count && f.min_count > 1 ? ` (${t("ontology.min", { count: f.min_count })})` : ""}`;
          const mustFields =
            r.fields?.filter((f) => (f.required || f.min_count) && f.severity !== "warning") ?? [];
          const softFields =
            r.fields?.filter((f) => (f.required || f.min_count) && f.severity === "warning") ?? [];
          const parts = [
            r.links?.allowed &&
              (r.links.allowed.length
                ? `${t("ontology.allowed")}: ${r.links.allowed.join(", ")}`
                : t("ontology.no_links")),
            hard.length > 0 && `${t("ontology.required")}: ${hard.map(need).join("; ")}`,
            soft.length > 0 && `${t("ontology.recommended")}: ${soft.map(need).join("; ")}`,
            mustFields.length > 0 &&
              `${t("ontology.required")} ${t("ontology.field")}: ${mustFields.map(field).join(", ")}`,
            softFields.length > 0 &&
              `${t("ontology.recommended")} ${t("ontology.field")}: ${softFields.map(field).join(", ")}`,
          ].filter(Boolean);
          return (
            <li key={`rule.${r.code}`}>
              <span>
                {t("ontology.rule")} <code>{r.applies_to ?? r.code}</code>
                {parts.map((part) => ` · ${part}`).join("")}
              </span>
            </li>
          );
        })}
      </ul>
    </Fold>
  );
}

/** «concept.kind.sample» → «Вид: образец», «template.atom.deliverable» → «Правило: результат»; the code only when
 * the definitions have no name for it. */
function changeName(entry: string, definitions: Definitions, t: TFunction, lang: string): string {
  const [part, scheme = "", ...rest] = entry.split(".");
  const code = rest.join(".");
  const label = (c?: Concept) => c?.label?.[lang] ?? c?.label?.en;
  const concepts = definitions.concepts ?? [];
  if (part === "concept") {
    const name = label(concepts.find((c) => c.scheme === scheme && c.code === code));
    const word = ["kind", "rel", "property"].includes(scheme) ? t(`ontology.${scheme}`) : scheme;
    return name ? `${word}: ${name}` : entry;
  }
  if (part === "template") {
    const name = label(concepts.find((c) => c.scheme === "kind" && c.code === code));
    return name ? `${t("ontology.rule")}: ${name}` : entry;
  }
  return entry;
}

export function OntologyImpact({ preview }: { preview: Preview }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("ru") ? "ru" : "en";
  const commit = (preview.source as { commit?: unknown }).commit;
  const definitions = (preview.definitions ?? {}) as Definitions;
  return (
    <section aria-live="polite">
      <p>{t("ontology.impact", { records: preview.records, links: preview.links, move: preview.move })}</p>
      {(["added", "removed", "changed"] as const).map(
        (k) =>
          preview.diff[k].length > 0 && (
            <p key={k}>
              {t(`ontology.${k}`)} ·{" "}
              {preview.diff[k].map((x) => changeName(x, definitions, t, lang)).join(", ")}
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
          {/* the record by a link, never by its id */}
          <Link to="/atom/$ref" params={{ ref: `atm:${change.record}` }} className="chat-source">
            {change.from} → {change.to}
          </Link>
        </p>
      ))}
      <DefinitionRows definitions={preview.definitions as Definitions} />
      {/* the fingerprints are for checking by hand: out of the way */}
      <Fold summary={t("ontology.fingerprint")} level={4}>
        <p>
          <Fingerprint value={preview.digest} />
        </p>
        {typeof commit === "string" && (
          <p>
            {t("ontology.commit")} <Fingerprint value={commit} />
          </p>
        )}
      </Fold>
    </section>
  );
}
