// «Исходник» of the editor: a draft as one document and back. Without React: a text typed there is read when the editor
// goes, and by the page that shows it.
import { langString } from "../../ui/lang";
import { documentToRecord, KNOWN, recordToDocument } from "../record/doc";
import { type Draft, ownGist, propertyCode, withKind } from "./proposal";

/** The own properties the source view can show: one text each, under a name that is no key of the source itself. */
const inSource = (extra: Draft["extra"]) => {
  const alone = (name: string) => extra.filter((x) => x.property === name).length === 1;
  return extra.filter((x) => x.value.trim() && !KNOWN.has(x.property) && alone(x.property));
};

/** A key of the source that is a code already; any other is the name of a property. */
const CODE = /^[a-z][a-z0-9_]*$/;

/** Without the rows nobody reads back: «О чём», the file of the source with its page, the basis. They are after the
 * source as they were before it. */
export function sourceOf(d: Draft, lang: string): string {
  return recordToDocument(
    {
      kind: d.kind,
      label: langString(d.label, lang),
      tags: (d.values.tags as string[]) ?? [],
      qualifiers: inSource(d.extra).map((x) => ({
        property: x.property,
        label: langString(x.label, lang),
        value_text: x.value,
      })),
    },
    null,
    d.sources.map(({ quote }) => ({ quote })),
    lang,
    { summary: ownGist(d), body: d.body },
  );
}

/** The draft with what is written in its source; throws when the head cannot be read. base: see withKind. */
export function withSource(d: Draft, text: string, base?: Record<string, unknown>): Draft {
  const gist = !!ownGist(d).trim();
  const r = documentToRecord(text, gist, d.sources.length > 0);
  // a property the source does not show stays as it is: its absence there says nothing
  const shown = inSource(d.extra);
  const gone = shown.filter((x) => !(x.property in r.qualifiers));
  const extra = d.extra
    .filter((x) => !gone.includes(x))
    .map((x) => (shown.includes(x) ? { ...x, value: r.qualifiers[x.property] ?? "" } : x));
  for (const [label, value] of Object.entries(r.qualifiers)) {
    if (shown.some((x) => x.property === label)) continue;
    extra.push({ property: CODE.test(label) ? label : propertyCode(label, extra), label, value });
  }
  return {
    ...withKind({ ...d, body: r.body }, r.kind, base),
    label: r.label,
    summary: gist ? r.summary_plain : d.summary,
    extra,
    removed: [...(d.removed ?? []), ...gone.map((x) => x.property)],
    values: { ...d.values, tags: r.tags },
    sources:
      r.quote && d.sources[0] ? [{ ...d.sources[0], quote: r.quote }, ...d.sources.slice(1)] : d.sources,
  };
}
