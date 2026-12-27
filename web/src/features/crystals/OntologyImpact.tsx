import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { Preview } from "../../api/queries/ontology";
import { Fold } from "../../ui/Fold";
import { IconButton } from "../../ui/IconButton";
import { useCopy } from "../../ui/useCopy";
import "./ontology.css";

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

/** What applying does: nothing, nothing because something stands in the way, only adds, or changes what is there. */
export function verdict(preview: Preview): "nothing" | "blocked" | "adds" | "changes" {
  const { added, removed, changed } = preview.diff;
  if (preview.conflicts.length) return "blocked";
  if (preview.move || preview.transforms?.length || removed.length) return "changes";
  if (added.length) return "adds";
  return changed.length ? "changes" : "nothing";
}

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
  );
}

/** How many names a sentence takes; all of them stand under «Подробно». */
const NAMED = 6;

/** «concept.kind.sample» → «вид «Образец»», «template.atom.deliverable» → «правило «Результат»», «kind.sample» (a
 * record in the way) → «вид «Образец»»; the code only when the definitions have no name for it. */
function changeName(entry: string, definitions: Definitions, t: TFunction, lang: string): string {
  const [part = "", ...rest] = entry.replace(/^concept\./, "").split(".");
  const rule = part === "template";
  const word = rule ? "rule" : part;
  const code = (rule ? rest.slice(1) : rest).join(".");
  if (!code || !["kind", "rel", "property", "rule"].includes(word)) return entry;
  const found = definitions.concepts?.find((c) => c.scheme === (rule ? "kind" : part) && c.code === code);
  return t(`ontology.named.${word}`, { name: found?.label?.[lang] ?? found?.label?.en ?? code });
}

/** The changes in words, the first few by name. A new kind comes with its rule: the rule is not named again. */
function changeNames(entries: string[], definitions: Definitions, t: TFunction, lang: string): string {
  const kinds = new Set(entries.filter((x) => x.startsWith("concept.kind.")).map((x) => x.slice(13)));
  const names = entries
    .filter((x) => !(x.startsWith("template.") && kinds.has(x.split(".").slice(2).join("."))))
    .map((x) => changeName(x, definitions, t, lang));
  const rest = names.length - NAMED;
  return [names.slice(0, NAMED).join(", "), rest > 0 && t("ontology.more", { count: rest })]
    .filter(Boolean)
    .join(" ");
}

/** What will change, as an answer: what comes, what goes, and whether the records that are there stay as they are. */
export function OntologyImpact({ preview }: { preview: Preview }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("ru") ? "ru" : "en";
  const commit = (preview.source as { commit?: unknown }).commit;
  const definitions = (preview.definitions ?? {}) as Definitions;
  const does = verdict(preview);
  // the records that get another kind and the ones that come from the main crystal: never the same ones
  const records = preview.move + (preview.transforms?.length ?? 0);
  return (
    <section className="ontology-impact" aria-live="polite">
      {(["added", "changed", "removed"] as const).map(
        (k) =>
          preview.diff[k].length > 0 && (
            <p key={k}>
              {t(`ontology.${k}`, { what: changeNames(preview.diff[k], definitions, t, lang) })}
            </p>
          ),
      )}
      {does === "blocked" ? (
        <p className="fielderr" role="alert">
          {t("ontology.conflicts", { what: changeNames(preview.conflicts, definitions, t, lang) })}
        </p>
      ) : does === "nothing" ? (
        <p>{t("ontology.nothing")}</p>
      ) : (
        <p>{records ? t("ontology.records", { count: records }) : t("ontology.kept")}</p>
      )}
      <Fold summary={t("ontology.details")} level={4}>
        {preview.transforms?.map((change) => (
          <p key={change.record}>
            {/* the record by a link, never by its id */}
            <Link to="/atom/$ref" params={{ ref: `atm:${change.record}` }} className="chat-source">
              {change.from} → {change.to}
            </Link>
          </p>
        ))}
        <DefinitionRows definitions={definitions} />
        <p>
          {t("ontology.fingerprint")} <Fingerprint value={preview.digest} />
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
