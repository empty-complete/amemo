import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { Fold } from "../../ui/Fold";

type Change = components["schemas"]["TeamComparison"]["changes"][number];

// Fields whose values are codes with their own texts; the rest (names, instructions) are shown as written.
const CODED = new Set([
  "style",
  "language",
  "model_policy",
  "tools",
  "sources",
  "model",
  "effort",
  "initiative",
  "tone",
  "detail",
  "focus",
]);
const LONG = 80;

/** The changed part of a long text with a few words around it, for both versions; line breaks are kept. */
export function around(a: string, b: string): [string, string] {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const head = a.slice(0, p).split(/(?<=\s)/);
  const tail = a.slice(a.length - s).split(/(?=\s)/);
  const before = (head.length > 4 ? "…" : "") + head.slice(-4).join("");
  const after = tail.slice(0, 4).join("") + (tail.length > 4 ? "…" : "");
  return [before + a.slice(p, a.length - s) + after, before + b.slice(p, b.length - s) + after];
}

export function TeamComparison({ changes }: { changes: Change[] }) {
  const { t } = useTranslation();
  const word = (field: string, v: unknown): string => {
    if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) return "—";
    if (Array.isArray(v)) return v.map((x) => word(field, x)).join(", ");
    if (typeof v !== "string") return JSON.stringify(v);
    return CODED.has(field) ? t(`teamBuilder.${v}`, { defaultValue: v }) : v;
  };
  const name = (c: Change) =>
    c.section === "roles"
      ? t(`teamBuilder.role_${c.id}`, { defaultValue: c.id })
      : c.section === "styles"
        ? t(`teamBuilder.${c.id}`, { defaultValue: c.id })
        : c.id;

  if (changes.length === 0) return <p>{t("teamBuilder.same")}</p>;
  const label = (field: string) => t(`teamBuilder.${field}`, { defaultValue: field });
  const long = (f: Change["fields"][number]) =>
    typeof f.before === "string" && typeof f.after === "string" && (f.before + f.after).length > LONG;
  return (
    <ul className="team-compare">
      {changes.map((c) => (
        <li key={`${c.section}.${c.id}`}>
          <strong>
            {t(`teamBuilder.section_${c.section}`)}
            {c.section !== "preferences" && (
              <>
                {" "}
                {name(c)} · {t(`teamBuilder.${c.change}`)}
              </>
            )}
          </strong>
          {/* each changed field is a row: its name, then the old and the new value */}
          {c.fields.length > 0 && (
            <dl>
              {c.fields.map((f) => (
                <div key={f.field}>
                  <dt>{label(f.field)}</dt>
                  <dd>
                    {long(f)
                      ? t("teamBuilder.changed")
                      : `${word(f.field, f.before)} → ${word(f.field, f.after)}`}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {c.fields.some(long) && (
            <Fold summary={t("teamBuilder.details")} level={4}>
              {c.fields.filter(long).map((f) => {
                const [was, now] = around(String(f.before), String(f.after));
                return <pre key={f.field}>{`${label(f.field)}\n− ${was}\n+ ${now}`}</pre>;
              })}
            </Fold>
          )}
        </li>
      ))}
    </ul>
  );
}
